const { execFile } = require("child_process");

function execFilePromise(bin, args, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      {
        shell: false,
        timeout: timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (err) {
          const message = (stderr || stdout || err.message || "").trim();
          const wrapped = new Error(message || `${bin} exited with error`);
          wrapped.code = err.code;
          wrapped.stdout = stdout;
          wrapped.stderr = stderr;
          return reject(wrapped);
        }
        resolve({ stdout: stdout || "", stderr: stderr || "" });
      }
    );
  });
}

module.exports = { execFilePromise };
