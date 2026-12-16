// Keep the surrounding evidence readable when a request contains a local path.
// Highlight exactly the sensitive text ranges, never the whole conversation.
// This runs only in disposable verification pages, never the product renderer.
export async function capturePrivate(page, options, { extra = [], colour = "#bfc6cd" } = {}) {
  const data = await page.evaluate(
    ({ extra }) => {
      if (!("highlights" in CSS)) throw Error("This browser cannot redact text safely.");
      const masks = new Highlight();
      const privateParts = [
        /(?:[A-Za-z]:[\\/](?:Users|Temp)[\\/]|\/(?:Users|home|tmp|private|var|root)\/)[^\n"'<>]*/gi,
        /\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi,
        /(?:\bBearer\s+|#ui=|(?:uiToken|agentToken)[\x22':=\s]+)\S+|\b(?:sk-|gh[opusr]_|github_pat_)[a-z\d._-]{12,}/gi,
        /\b[a-zA-Z0-9_-]{43,}\b/g,
        ...extra.map((x) => new RegExp(x, "gi")),
      ];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        if (n.parentElement?.closest("style,script,textarea,noscript")) continue;
        for (const pattern of privateParts) {
          for (const m of n.data.matchAll(pattern)) {
            if (!m[0].length) continue;
            const range = new Range();
            range.setStart(n, m.index);
            range.setEnd(n, m.index + m[0].length);
            masks.add(range);
          }
        }
      }
      CSS.highlights.set("privacy", masks);
      let fields = 0;
      for (const field of document.querySelectorAll("input,textarea")) {
        if (privateParts.some((p) => field.value.search(p) !== -1)) {
          field.setAttribute("data-private-fixture", "");
          fields++;
        }
      }
      return { ranges: masks.size, fields };
    },
    { extra },
  );
  try {
    const style =
      (options.style ?? "") +
      "\n::highlight(privacy) { background-color: " +
      colour +
      " !important; color: " +
      colour +
      " !important; text-decoration: none !important; text-shadow: none !important } [data-private-fixture]{ color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; background-color: " +
      colour +
      " !important }";
    await page.screenshot({ ...options, style, animations: "disabled" });
    return data;
  } finally {
    await page
      .evaluate(() => {
        CSS.highlights.delete("privacy");
        for (const f of document.querySelectorAll("[data-private-fixture]")) f.removeAttribute("data-private-fixture");
      })
      .catch(() => {});
  }
}
