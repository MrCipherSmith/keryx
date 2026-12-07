/** Registers the install worker in a production build, once the page has loaded, so the install does not compete with the
 * first render for connections. Installability is an enhancement: a browser without service workers, or a registration
 * that fails, changes nothing for the person using the application. */
export function registerServiceWorker(enabled: boolean = import.meta.env.PROD): void {
  if (!enabled) return;
  const register = () => {
    try {
      if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
    } catch {
      // Registration is best effort; nothing is reported.
    }
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
