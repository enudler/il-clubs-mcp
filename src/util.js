// Small helpers shared by the server, the pages and the sources.
import fs from "node:fs";
import path from "node:path";

export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

/** A file in the data folder. */
export const dataFile = (name) => path.join(process.env.DATA_DIR || "data", name);

/** Replaces a file in one step, readable by this user only, so a failed or cut write leaves the old one. */
export function writePrivate(file, data, tmp = `${file}.tmp`) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(tmp, { force: true }); // a leftover would keep its old mode
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  try {
    const dirFd = fs.openSync(dir, "r");
    try {
      fs.fsyncSync(dirFd);
    } finally {
      fs.closeSync(dirFd);
    }
  } catch {
    // Not every platform can open or sync a directory.
  }
}

/** A request body as text, refused with status 413 past `max` characters. */
export function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (c) => {
      data += c;
      if (data.length > max) {
        req.destroy();
        reject(Object.assign(new Error("Payload too large"), { status: 413 }));
      }
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

/** Keeps a response's cookies in `jar`. */
export function keepCookies(jar, res) {
  for (const c of res.headers.getSetCookie()) {
    const pair = c.split(";")[0];
    const eq = pair.indexOf("=");
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1));
  }
}

export const cookieHeader = (jar) => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");

/** The number a pattern's first group finds in a text ("1,234" is 1234), or null. */
export const number = (text, re) => {
  const m = String(text ?? "").match(re);
  return m ? Number(m[1].replace(/,/g, "")) : null;
};

/** A run of digits long enough to be an ID or a card number, taken out of text a club wrote. */
export const maskDigits = (text) => String(text).replace(/\d{5,}/g, "…");
