(function(){
  function detectLang(){
    try{var s=localStorage.getItem("launchpad_lang");if(s==="en"||s==="es")return s;}catch(e){}
    return ((navigator.language||"es").toLowerCase().startsWith("en")?"en":"es");
  }
  function detectTheme(){
    try{var s=localStorage.getItem("launchpad_theme");if(s==="light"||s==="dark")return s;}catch(e){}
    return window.matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";
  }
  var lang=detectLang(), theme=detectTheme();
  document.documentElement.lang=lang;
  document.documentElement.setAttribute("data-theme",theme);
  if(theme==="light"){
    document.documentElement.style.setProperty("--bg","#f4f5f8");
    document.documentElement.style.setProperty("--text","#12141a");
    document.documentElement.style.setProperty("--muted","#5c6578");
    document.documentElement.style.setProperty("--accent","#4f46e5");
    document.documentElement.style.setProperty("--border","#d8dde8");
  }
})();
