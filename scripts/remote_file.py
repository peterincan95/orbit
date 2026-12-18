"""A read-only file over HTTP range requests, so h5py can read one variable
of a remote NetCDF-4 file without downloading the whole file."""
import io
import time
import urllib.request

BLOCK = 512 * 1024


class RemoteFile(io.RawIOBase):
    def __init__(self, url, size=None):
        self.url, self.pos, self.blocks, self.fetched = url, 0, {}, 0
        if size is None:
            request = urllib.request.Request(url, method="HEAD")
            with urllib.request.urlopen(request, timeout=60) as response:
                size = int(response.headers["Content-Length"])
        self.size = size

    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.pos

    def seek(self, offset, whence=0):
        self.pos = {0: offset, 1: self.pos + offset, 2: self.size + offset}[whence]
        return self.pos

    def _block(self, i):
        if i not in self.blocks:
            start, end = i * BLOCK, min(self.size, (i + 1) * BLOCK) - 1
            for attempt in range(5):
                try:
                    request = urllib.request.Request(self.url, headers={"Range": f"bytes={start}-{end}"})
                    with urllib.request.urlopen(request, timeout=120) as response:
                        self.blocks[i] = response.read()
                    break
                except OSError:
                    if attempt == 4:
                        raise
                    time.sleep(2 * (attempt + 1))
            self.fetched += end - start + 1
        return self.blocks[i]

    def readinto(self, buffer):
        n = min(len(buffer), self.size - self.pos)
        if n <= 0:
            return 0
        out, at = memoryview(buffer), 0
        while at < n:
            i, offset = divmod(self.pos + at, BLOCK)
            chunk = self._block(i)[offset:offset + n - at]
            out[at:at + len(chunk)] = chunk
            at += len(chunk)
        self.pos += n
        return n
