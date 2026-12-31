const PENDING_MS = 10 * 60 * 1000;

export const refused = (message) => Object.assign(new Error(message), { refused: true });

// An answer that is not the club's JSON: a dropped session, the site's bot wall, or the site failing.
export function badAnswer(name, status, text) {
  const kind = status >= 500 ? "error" : /<html|captcha|incapsula|cloudflare/i.test(text) ? "blocked" : [401, 403, 419].includes(status) ? "expired" : "error";
  const words = {
    expired: `${name}: the session expired; the user signs in again at login_url`,
    blocked: `${name}: the site's bot wall answered (HTTP ${status}), not the club; try again later`,
    error: `${name}: the site failed (HTTP ${status})`,
  };
  return Object.assign(new Error(words[kind]), { kind });
}

/**
 * One SMS sign-in at a time per club. `open(memberId)` gets the club to send the code and returns a step that stays
 * open (with `close()`) until the code is typed; `check(step, code)` throws to let the code be typed again; whatever
 * `complete(step, checked)` does, the step ends after it.
 */
export function smsLogin({ open, check, complete }) {
  let pending = null;
  let opening = null;
  let finishing = null;

  function end() {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.close().catch(() => {});
    pending = null;
  }

  function pendingLogin() {
    if (!pending) return null;
    return { prompt: "נשלח אליך קוד ב-SMS.", field: { name: "code", label: "הקוד מה-SMS", pattern: "\\d{4,8}" }, finish: "להתחבר" };
  }

  async function start(typed, openFn) {
    // Both platforms want the ID as nine digits.
    const memberId = typed.padStart(9, "0");
    end();
    const handle = await openFn(memberId);
    const p = { ...handle, id: memberId };
    p.timer = setTimeout(() => pending === p && end(), PENDING_MS).unref();
    pending = p;
    return { next: pendingLogin() };
  }

  async function finish({ code }) {
    const step = pending;
    if (!step) throw refused("עברו 10 דקות או שהשרת הופעל מחדש. להתחיל שוב.");
    const checked = await check(step, code);
    try {
      return await complete(step, checked);
    } finally {
      end();
    }
  }

  return {
    pendingLogin,
    // The club takes up to a minute to send the SMS, so a second press joins the first instead of sending another code.
    login: ({ id }, openFn = open) => (opening ??= start(id, openFn).finally(() => (opening = null))),
    finishLogin: (fields) => (finishing ??= finish(fields).finally(() => (finishing = null))),
    end,
  };
}
