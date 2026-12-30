/* Keep the Stripe session id out of the visible URL and browser history.
   Loaded first in <head>, right after the CSP and no-referrer policy, so it
   runs before any other script and before any other subresource request. */
(function () {
  var p = new URLSearchParams(location.search), s = p.get("session_id");
  if (!s) return;
  window.__t3Session = s;
  p.delete("session_id");
  var q = p.toString();
  history.replaceState(history.state, "", location.pathname + (q ? "?" + q : "") + location.hash);
})();
