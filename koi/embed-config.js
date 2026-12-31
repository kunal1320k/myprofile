// Embed profile for the koi pond panel on the personal site. The full page
// keeps its original configuration; only koi/embed.html?embed=1 loads this.
(function () {
  "use strict";
  var q = new URLSearchParams(window.location.search);
  if (q.get("embed") !== "1") return;

  var narrow = window.innerWidth < 420;
  CONFIG.embed = { noBoat: true, noClouds: true, theme: "midnight" };
  // The cloud-shadow field is tuned for the full-size world. In the small
  // embed its hard two-tone threshold turns into large rectangular patches,
  // so keep the lighting even instead.
  CONFIG.clouds.shade = 0;

  if (narrow) {
    // A slim phone panel: fewer, smaller fish and a calmer water surface so
    // the pond still reads clearly at ~140 x 210 CSS px.
    CONFIG.koi.count = 6;
    CONFIG.koi.sizeScale = 0.75;
    // Spread the six fish across the colourways instead of keeping only the
    // first three varieties in the stock list.
    CONFIG.koi.varieties = {
      tancho: 1, kohaku: 1, ogon: 1, showa: 1, asagi: 1, sanke: 1,
      shiro: 1, chagoi: 1, platinum: 1, utsuri: 1, bekko: 1,
    };
    CONFIG.minnows.schools = 1;
    CONFIG.butterflies.count = 1;
    CONFIG.dragonflies.count = 1;
    CONFIG.pads.clusters = [2, 2];
    CONFIG.pads.perCluster = [2, 2];
    CONFIG.pads.size = [22, 32];
    CONFIG.pads.flowerChance = 0.45;
    CONFIG.weeds.clumps = 4;
    CONFIG.surfaceMoss.clumps = 4;
    CONFIG.surfaceMoss.size = [7, 11];
    CONFIG.moss.clumps = 8;
    CONFIG.stones.count = 3;
    CONFIG.reeds.clusters = 2;
    CONFIG.tufts.count = 5;
    CONFIG.shoreFlowers.clusters = 2;
    CONFIG.duckweed.patches = 4;
    CONFIG.duckweed.spread = [12, 9];
    CONFIG.hyacinths.count = 1;
    CONFIG.striders.count = 2;
    CONFIG.stepping.runs = 0;
    CONFIG.stepping.loners = 2;
  } else {
    // The wide desktop panel: a broader pond with a few more fish and plants.
    CONFIG.koi.count = 10;
    CONFIG.koi.sizeScale = 0.78;
    CONFIG.koi.varieties = {
      kohaku: 1, ogon: 1, sanke: 1, tancho: 1, showa: 1, asagi: 1,
      shiro: 1, chagoi: 1, utsuri: 1, bekko: 1, platinum: 1,
    };
    CONFIG.minnows.schools = 2;
    CONFIG.butterflies.count = 2;
    CONFIG.dragonflies.count = 2;
    CONFIG.pads.clusters = [2, 3];
    CONFIG.pads.perCluster = [2, 3];
    CONFIG.pads.size = [24, 40];
    CONFIG.weeds.clumps = 8;
    CONFIG.surfaceMoss.clumps = 8;
    CONFIG.surfaceMoss.size = [8, 14];
    CONFIG.moss.clumps = 14;
    CONFIG.stones.count = 6;
    CONFIG.reeds.clusters = 3;
    CONFIG.tufts.count = 10;
    CONFIG.shoreFlowers.clusters = 4;
    CONFIG.duckweed.patches = 8;
    CONFIG.duckweed.spread = [20, 14];
    CONFIG.hyacinths.count = 2;
    CONFIG.striders.count = 4;
    CONFIG.stepping.runs = 1;
    CONFIG.stepping.loners = 3;
  }
})();
