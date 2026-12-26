// Minimal test harness that runs under macOS's built-in JavaScriptCore shell
// (`jsc -m tests/<file>.js`), under Node (`node tests/<file>.js`), or in a browser.
const out = (typeof print === 'function') ? print : (...a) => console.log(...a);
if (typeof globalThis.console === 'undefined') {
  globalThis.console = { log: out, warn: out, error: out, info: out };
}
export const log = (...a) => out(a.join(' '));
export const now = () => (typeof preciseTime === 'function') ? preciseTime() * 1000
  : (typeof performance !== 'undefined' ? performance.now() : Date.now());

let failures = 0, checks = 0;
export function check(cond, msg) {
  checks++;
  if (!cond) { failures++; out('  FAIL: ' + msg); }
  else out('  ok:   ' + msg);
}
export function approx(a, b, rel, msg) {
  const err = Math.abs(a - b) / Math.max(1e-300, Math.abs(b));
  check(err <= rel, `${msg} (got ${a.toPrecision(6)}, want ${b.toPrecision(6)}, rel err ${err.toExponential(2)})`);
}
export function summary(name) {
  out(`${failures === 0 ? 'PASS' : 'FAILED'} ${name}: ${checks - failures}/${checks} checks`);
  if (failures > 0 && typeof quit === 'function') quit(1);
  if (failures > 0 && typeof process !== 'undefined') process.exit(1);
}
