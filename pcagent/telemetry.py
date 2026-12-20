"""PC-side telemetry: CPU and GPU utilisation in percent, sampled once a second.

This is the future "PC agent": on the real product it sends these raw numbers
to the device over USB and does nothing else. It uses only Windows performance
counters (PDH) -- no admin rights, no drivers, any CPU and any GPU vendor.

  CPU: \\Processor Information(_Total)\\% Processor Utility   (what Task Manager shows)
  GPU: \\GPU Engine(*)\\Utilization Percentage                (Windows 10 1709+)
       per-process values are summed per engine, the busiest engine wins
       (also what Task Manager shows).

Run this file directly to print live values:  python pcagent/telemetry.py
"""
import ctypes
import re
import threading
import time
from ctypes import wintypes

PDH_FMT_DOUBLE = 0x00000200
PDH_MORE_DATA = 0x800007D2
VALID_STATUS = (0, 1)  # PDH_CSTATUS_VALID_DATA, PDH_CSTATUS_NEW_DATA

CPU_COUNTERS = (
    r"\Processor Information(_Total)\% Processor Utility",
    r"\Processor(_Total)\% Processor Time",  # fallback for old Windows
)
GPU_COUNTER = r"\GPU Engine(*)\Utilization Percentage"
REOPEN_EVERY = 30  # samples; re-expands the GPU wildcard so new processes are counted


class _CounterValue(ctypes.Structure):
    _fields_ = [("CStatus", wintypes.DWORD), ("doubleValue", ctypes.c_double)]


class _CounterItem(ctypes.Structure):
    _fields_ = [("szName", wintypes.LPWSTR), ("FmtValue", _CounterValue)]


_pdh = ctypes.WinDLL("pdh")
_H = ctypes.c_void_p
_pdh.PdhOpenQueryW.argtypes = [wintypes.LPCWSTR, ctypes.c_void_p, ctypes.POINTER(_H)]
_pdh.PdhAddEnglishCounterW.argtypes = [_H, wintypes.LPCWSTR, ctypes.c_void_p, ctypes.POINTER(_H)]
_pdh.PdhCollectQueryData.argtypes = [_H]
_pdh.PdhCloseQuery.argtypes = [_H]
_pdh.PdhGetFormattedCounterValue.argtypes = [
    _H, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(_CounterValue)]
_pdh.PdhGetFormattedCounterArrayW.argtypes = [
    _H, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p]
for _f in (_pdh.PdhOpenQueryW, _pdh.PdhAddEnglishCounterW, _pdh.PdhCollectQueryData,
           _pdh.PdhCloseQuery, _pdh.PdhGetFormattedCounterValue, _pdh.PdhGetFormattedCounterArrayW):
    _f.restype = wintypes.DWORD

_PID_PREFIX = re.compile(r"^pid_\d+_")


class _Query:
    def __init__(self):
        self.query = _H()
        if _pdh.PdhOpenQueryW(None, None, ctypes.byref(self.query)) != 0:
            raise OSError("PdhOpenQuery failed")
        self.cpu = self._add(CPU_COUNTERS)
        self.gpu = self._add((GPU_COUNTER,))
        _pdh.PdhCollectQueryData(self.query)  # rate counters need a first sample

    def _add(self, paths):
        for path in paths:
            counter = _H()
            if _pdh.PdhAddEnglishCounterW(self.query, path, None, ctypes.byref(counter)) == 0:
                return counter
        return None

    def close(self):
        _pdh.PdhCloseQuery(self.query)

    def read(self):
        """-> (cpu %, gpu %); a value is None when it is not available."""
        _pdh.PdhCollectQueryData(self.query)
        return self._read_cpu(), self._read_gpu()

    def _read_cpu(self):
        if self.cpu is None:
            return None
        value = _CounterValue()
        if _pdh.PdhGetFormattedCounterValue(self.cpu, PDH_FMT_DOUBLE, None, ctypes.byref(value)) != 0:
            return None
        if value.CStatus not in VALID_STATUS:
            return None
        return max(0.0, min(100.0, value.doubleValue))

    def _read_gpu(self):
        if self.gpu is None:
            return None
        size, count = wintypes.DWORD(0), wintypes.DWORD(0)
        rc = _pdh.PdhGetFormattedCounterArrayW(
            self.gpu, PDH_FMT_DOUBLE, ctypes.byref(size), ctypes.byref(count), None)
        if rc != PDH_MORE_DATA or size.value == 0:
            return None
        buf = ctypes.create_string_buffer(size.value)
        rc = _pdh.PdhGetFormattedCounterArrayW(
            self.gpu, PDH_FMT_DOUBLE, ctypes.byref(size), ctypes.byref(count), buf)
        if rc != 0:
            return None
        items = ctypes.cast(buf, ctypes.POINTER(_CounterItem))
        engines = {}  # engine (adapter + engine index + type) -> summed utilisation
        for i in range(count.value):
            item = items[i]
            if item.FmtValue.CStatus not in VALID_STATUS:
                continue
            engine = _PID_PREFIX.sub("", item.szName or "")
            engines[engine] = engines.get(engine, 0.0) + item.FmtValue.doubleValue
        if not engines:
            return 0.0
        return max(0.0, min(100.0, max(engines.values())))


class Telemetry:
    """Background sampler. Read .cpu / .gpu / .seq from any thread."""

    def __init__(self, period: float = 1.0):
        self.period = period
        self.cpu = None
        self.gpu = None
        self.seq = 0  # increments with every new sample
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()

    def _run(self):
        query = _Query()
        samples = 0
        while not self._stop.wait(self.period):
            self.cpu, self.gpu = query.read()
            self.seq += 1
            samples += 1
            if samples % REOPEN_EVERY == 0:
                query.close()
                query = _Query()
        query.close()


if __name__ == "__main__":
    t = Telemetry()
    last = 0
    while True:
        time.sleep(0.2)
        if t.seq != last:
            last = t.seq
            fmt = lambda v: "  n/a" if v is None else f"{v:5.1f}"
            print(f"cpu {fmt(t.cpu)} %   gpu {fmt(t.gpu)} %", flush=True)
