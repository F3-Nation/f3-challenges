export const THEME_KEY = "theme";
export const BAR = { light: "#ffffff", dark: "#0b0c0d" } as const;
/** The installed app's opening screen and bar. The web manifest cannot read a CSS token. */
export const APP_BACKDROP = "#000000";

// Runs before first paint. System is no attribute. While Light or Dark is
// chosen, every theme-color meta follows it: Next and React put the server's
// metas back on hydration and on client navigation, so a head observer
// repaints them whenever they change.
export const THEME_SCRIPT = `(function(){var d=document.documentElement,t;try{t=localStorage.getItem("${THEME_KEY}")}catch(e){}if(t==="light"||t==="dark")d.setAttribute("data-theme",t);var f=function(){var a=d.getAttribute("data-theme");if(a!=="light"&&a!=="dark")return;var c=a==="dark"?"${BAR.dark}":"${BAR.light}";document.querySelectorAll('meta[name="theme-color"]').forEach(function(m){if(m.getAttribute("content")!==c)m.setAttribute("content",c)})};f();try{new MutationObserver(f).observe(document.head,{childList:true,subtree:true,attributes:true,attributeFilter:["content"]})}catch(e){}})()`;
