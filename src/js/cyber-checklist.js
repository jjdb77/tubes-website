// Gratis tool: cyber security checklist (/tools/cyber-security-checklist/).
// Alles blijft in de browser: de antwoorden staan in localStorage, de CSV wordt
// hier gemaakt. Geen fetch, beacon of formulierpost; de CSP op /tools/* zou het
// ook blokkeren.
(function () {
  const root = document.querySelector("[data-cc]");
  if (!root) return;
  const KEY = "tubes-cyber-checklist";
  let state = {};
  try { state = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { state = {}; }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} };

  const boxes = [...root.querySelectorAll("[data-cc-item]")];
  const fields = [...root.querySelectorAll("[data-cc-field]")];
  boxes.forEach((b) => { b.checked = state[b.dataset.ccItem] === true; });
  fields.forEach((f) => { f.value = typeof state[f.dataset.ccField] === "string" ? state[f.dataset.ccField] : ""; });

  function refresh() {
    const done = boxes.filter((b) => b.checked).length;
    root.querySelector("[data-cc-done]").textContent = done;
    root.querySelector("[data-cc-total]").textContent = boxes.length;
    root.querySelector("[data-cc-meter]").style.width = (boxes.length ? (100 * done) / boxes.length : 0) + "%";
    root.querySelectorAll("[data-cc-step]").forEach((step) => {
      const own = [...step.querySelectorAll("[data-cc-item]")];
      const n = own.filter((b) => b.checked).length;
      step.querySelector("[data-cc-count]").textContent = n + " / " + own.length;
      step.classList.toggle("is-done", n === own.length);
    });
  }

  root.addEventListener("change", (e) => {
    const t = e.target;
    if (t.dataset.ccItem) state[t.dataset.ccItem] = t.checked;
    else if (t.dataset.ccField) state[t.dataset.ccField] = t.value;
    else return;
    save(); refresh();
  });
  root.addEventListener("input", (e) => {
    if (e.target.dataset.ccField) { state[e.target.dataset.ccField] = e.target.value; save(); }
  });

  // Twee keer klikken in plaats van een confirm()-venster.
  const clear = root.querySelector("[data-cc-clear]");
  let armed = null;
  clear.addEventListener("click", () => {
    if (!armed) {
      clear.textContent = "Click again to clear everything";
      armed = setTimeout(() => { armed = null; clear.textContent = "Clear all"; }, 4000);
      return;
    }
    clearTimeout(armed); armed = null; clear.textContent = "Clear all";
    state = {}; save();
    boxes.forEach((b) => { b.checked = false; });
    fields.forEach((f) => { f.value = ""; });
    refresh();
  });

  root.querySelector("[data-cc-print]").addEventListener("click", () => window.print());

  root.querySelector("[data-cc-csv]").addEventListener("click", () => {
    const q = (v) => '"' + String(v).replace(/"/g, '""').replace(/^[=+\-@]/, "'$&") + '"';
    const rows = [["Step", "Type", "Item", "Done", "Who picks up the rest", "By when"]];
    root.querySelectorAll("[data-cc-step]").forEach((step, i) => {
      const id = step.dataset.ccStep;
      const title = (i + 1) + ". " + step.querySelector("h2").textContent.trim();
      const who = state[id + "-who"] || "";
      const when = state[id + "-when"] || "";
      step.querySelectorAll("[data-cc-item]").forEach((b) => {
        rows.push([title, "Do yourself", b.parentElement.textContent.trim(), b.checked ? "Yes" : "No", who, when]);
      });
      step.querySelectorAll(".cc-ask li").forEach((li) => {
        rows.push([title, "Ask your IT provider", li.textContent.trim(), "", who, when]);
      });
    });
    const csv = "﻿" + rows.map((r) => r.map(q).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = "cyber-security-checklist.csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  refresh();
})();
