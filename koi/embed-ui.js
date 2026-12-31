// Theme picker for the embedded koi pond. The default comes from
// embed-config.js (midnight); visitors can switch to any mood and the choice
// is remembered in localStorage. Only active in the embed shell.
(function () {
  "use strict";
  var q = new URLSearchParams(window.location.search);
  if (q.get("embed") !== "1") return;

  var STORE_KEY = "koi-pond-theme";
  var select = document.getElementById("koi-theme");
  if (!select || typeof MOODS === "undefined") return;

  var names = (typeof MOOD_ORDER !== "undefined" && MOOD_ORDER.length)
    ? MOOD_ORDER
    : Object.keys(MOODS);

  for (var i = 0; i < names.length; i++) {
    var name = names[i];
    var mood = MOODS[name];
    if (!mood) continue;
    var opt = document.createElement("option");
    opt.value = name;
    opt.textContent = mood.label || name;
    select.appendChild(opt);
  }

  function stored() {
    try {
      var v = window.localStorage.getItem(STORE_KEY);
      return v && MOODS[v] ? v : "";
    } catch (e) {
      return "";
    }
  }

  function remember(v) {
    try { window.localStorage.setItem(STORE_KEY, v); } catch (e) {}
  }

  var fallback = (CONFIG.embed && CONFIG.embed.theme) || "midnight";
  if (!MOODS[fallback]) fallback = "midnight";
  var initial = stored() || fallback;
  select.value = initial;

  select.addEventListener("change", function () {
    if (!MOODS[select.value]) return;
    setMood(select.value);
    remember(select.value);
  });

  // main.js boots inside its own jQuery ready callback (registered before this
  // script), so apply the saved choice in a ready callback that runs after the
  // boot default has been set.
  function applyInitial() {
    var want = stored() || initial;
    if (!MOODS[want]) return;
    select.value = want;
    if (typeof setMood === "function") setMood(want);
  }

  if (window.jQuery) {
    window.jQuery(applyInitial);
  } else if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", applyInitial);
  } else {
    applyInitial();
  }
})();
