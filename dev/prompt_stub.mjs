// The clack prompt object for the installer's wizard tests, with scripted answers.

export const CANCEL = Symbol.for("clack:cancel");

// Scripted prompt stub. Each call shifts the next answer off the queue and
// records what was asked, so we can assert the wizard asked the right things.
export function makePrompt(answers) {
  const asked = [];
  const refused = [];
  const take = (kind, opts) => {
    asked.push(`${kind}: ${opts.message}`);
    if (!answers.length) throw new Error(`unscripted ${kind}: ${opts.message}`);
    return answers.shift();
  };
  return {
    asked,
    refused,
    notes: [],
    logs: [],
    confirm: async (o) => take("confirm", o),
    // As clack does: an answer `validate` refuses is not taken, and the prompt waits for the next.
    text: async (o) => {
      for (;;) {
        const v = take("text", o);
        const bad = v === CANCEL ? undefined : o.validate?.(v);
        if (!bad) return v;
        refused.push(bad);
      }
    },
    select: async (o) => take("select", o),
    isCancel: (v) => v === CANCEL,
    note: function (body, title) { this.notes.push(`${title}\n${body}`); },
    log: {
      info: function (m) { this.parent.logs.push(["info", m]); },
      warn: function (m) { this.parent.logs.push(["warn", m]); },
      error: function (m) { this.parent.logs.push(["error", m]); },
      success: function (m) { this.parent.logs.push(["success", m]); },
    },
  };
}
export function wire(p) { p.log.parent = p; return p; }
