export const THEME_KEY = "theme";
export const BAR = { light: "#ffffff", dark: "#020617" } as const;

// Runs before first paint. System is no attribute. Also points both
// theme-color metas at the chosen color, now and once the head is parsed.
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("${THEME_KEY}");if(t!=="light"&&t!=="dark")return;document.documentElement.setAttribute("data-theme",t);var c=t==="dark"?"${BAR.dark}":"${BAR.light}";var f=function(){document.querySelectorAll('meta[name="theme-color"]').forEach(function(m){m.setAttribute("content",c)})};f();document.addEventListener("DOMContentLoaded",f)}catch(e){}})()`;
