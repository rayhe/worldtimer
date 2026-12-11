/* World Timer — shared core: virtual clock, time-zone math, solar position, city data, page nav.
   Plain script (no modules) so every page also works when opened straight from file://. */
(function () {
  'use strict';
  var WT = window.WT = {};
  var D2R = Math.PI / 180;
  WT.D2R = D2R;

  // ---------- virtual clock: real time plus a skew, so pages can scrub / time-lapse ----------
  var skew = 0;
  WT.now = function () { return Date.now() + skew; };
  WT.skew = function (v) { if (v !== undefined) skew = v; return skew; };

  // ---------- time zones ----------
  var fmt = {}, offCache = {};
  function partsOf(tz, ms) {
    var f = fmt[tz] || (fmt[tz] = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric'
    }));
    var o = {};
    f.formatToParts(ms).forEach(function (p) { if (p.type !== 'literal') o[p.type] = +p.value; });
    return o;
  }
  /** Minutes east of UTC for an IANA zone at an instant (cached per 15-minute bucket). */
  WT.offsetMin = function (tz, ms) {
    var bucket = Math.floor(ms / 900000), c = offCache[tz];
    if (c && c.b === bucket) return c.v;
    var v = 0;
    try {
      var t = bucket * 900000, p = partsOf(tz, t);
      v = Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t) / 60000);
    } catch (e) { v = 0; }
    offCache[tz] = { b: bucket, v: v };
    return v;
  };
  /** Wall-clock fields for a zone. `d` is a Date whose UTC getters read as local time there. */
  WT.local = function (tz, ms) {
    var off = WT.offsetMin(tz, ms), d = new Date(ms + off * 60000);
    return {
      d: d, off: off, h: d.getUTCHours(), m: d.getUTCMinutes(), s: d.getUTCSeconds(), ms: d.getUTCMilliseconds(),
      hours: d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600 + d.getUTCMilliseconds() / 3600000
    };
  };
  WT.localTz = function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; } };
  WT.pad = function (n) { return (n < 10 ? '0' : '') + n; };
  WT.fmtOffset = function (min) {
    var a = Math.abs(min);
    return 'UTC' + (min < 0 ? '−' : '+') + WT.pad(Math.floor(a / 60)) + ':' + WT.pad(a % 60);
  };
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  WT.fmtDate = function (d, short) {
    return short
      ? DAYS[d.getUTCDay()].slice(0, 3) + ' ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()].slice(0, 3)
      : DAYS[d.getUTCDay()] + ', ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear();
  };
  WT.fmtTime = function (l, secs) { return WT.pad(l.h) + ':' + WT.pad(l.m) + (secs ? ':' + WT.pad(l.s) : ''); };

  // ---------- sun ----------
  /** Subsolar point (degrees) at an instant. Low-precision almanac formulae, good to ~0.01 deg. */
  WT.sun = function (ms) {
    var d = ms / 86400000 - 10957.5;                       // days since J2000.0
    var g = (357.529 + 0.98560028 * d) * D2R;
    var L = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * D2R;
    var e = (23.439 - 0.00000036 * d) * D2R;
    var ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)) / D2R;
    var dec = Math.asin(Math.sin(e) * Math.sin(L)) / D2R;
    var gmst = (18.697374558 + 24.06570982441908 * d) * 15;
    var lon = ((ra - gmst) % 360 + 540) % 360 - 180;
    return { lat: dec, lon: lon, elon: L / D2R };          // elon: ecliptic longitude, for the moon's phase
  };
  /** Solar elevation in degrees at a place. */
  WT.elevation = function (sun, lat, lon) {
    var s = Math.sin(lat * D2R) * Math.sin(sun.lat * D2R) + Math.cos(lat * D2R) * Math.cos(sun.lat * D2R) * Math.cos((lon - sun.lon) * D2R);
    return Math.asin(Math.max(-1, Math.min(1, s))) / D2R;
  };
  /** Unit vector for a lat/lon; y is the north pole, +x is lon 0, +z is lon 90W (right-handed). */
  WT.vec = function (lat, lon) {
    var c = Math.cos(lat * D2R);
    return [c * Math.cos(lon * D2R), Math.sin(lat * D2R), -c * Math.sin(lon * D2R)];
  };
  /** Rough moon phase 0..1 (0 = new, 0.5 = full). */
  WT.moonPhase = function (ms) {
    var p = ((ms / 86400000 - 10962.76) / 29.530588853) % 1;
    return p < 0 ? p + 1 : p;
  };

  // ---------- moon ----------
  // The largest periodic terms of the lunar theory as tabulated by Meeus (Astronomical Algorithms, ch. 47), five numbers
  // each: multiples of D, M, M', F and a coefficient. Longitude and latitude in 1e-6 degrees, distance in metres.
  var MOON_LON = [0, 0, 1, 0, 6288774, 2, 0, -1, 0, 1274027, 2, 0, 0, 0, 658314, 0, 0, 2, 0, 213618, 0, 1, 0, 0, -185116, 0, 0, 0, 2, -114332, 2, 0, -2, 0, 58793,
    2, -1, -1, 0, 57066, 2, 0, 1, 0, 53322, 2, -1, 0, 0, 45758, 0, 1, -1, 0, -40923, 1, 0, 0, 0, -34720, 0, 1, 1, 0, -30383, 2, 0, 0, -2, 15327,
    0, 0, 1, 2, -12528, 0, 0, 1, -2, 10980, 4, 0, -1, 0, 10675, 0, 0, 3, 0, 10034, 4, 0, -2, 0, 8548, 2, 1, -1, 0, -7888, 2, 1, 0, 0, -6766,
    1, 0, -1, 0, -5163, 1, 1, 0, 0, 4987, 2, -1, 1, 0, 4036, 2, 0, 2, 0, 3994, 4, 0, 0, 0, 3861, 2, 0, -3, 0, 3665, 0, 1, -2, 0, -2689, 2, 0, -1, 2, -2602,
    2, -1, -2, 0, 2390, 1, 0, 1, 0, -2348, 2, -2, 0, 0, 2236, 0, 1, 2, 0, -2120, 0, 2, 0, 0, -2069, 2, -2, -1, 0, 2048, 2, 0, 1, -2, -1773,
    2, 0, 0, 2, -1595, 4, -1, -1, 0, 1215, 0, 0, 2, 2, -1110, 3, 0, -1, 0, -892];
  var MOON_LAT = [0, 0, 0, 1, 5128122, 0, 0, 1, 1, 280602, 0, 0, 1, -1, 277693, 2, 0, 0, -1, 173237, 2, 0, -1, 1, 55413, 2, 0, -1, -1, 46271, 2, 0, 0, 1, 32573,
    0, 0, 2, 1, 17198, 2, 0, 1, -1, 9266, 0, 0, 2, -1, 8822, 2, -1, 0, -1, 8216, 2, 0, -2, -1, 4324, 2, 0, 1, 1, 4200, 2, 1, 0, -1, -3359,
    2, -1, -1, 1, 2463, 2, -1, 0, 1, 2211, 2, -1, -1, -1, 2065, 0, 1, -1, -1, -1870, 4, 0, -1, -1, 1828, 0, 1, 0, 1, -1794, 0, 0, 0, 3, -1749,
    0, 1, -1, 1, -1565, 1, 0, 0, 1, -1491, 0, 1, 1, 1, -1475, 0, 1, 1, -1, -1410, 0, 1, 0, -1, -1344, 1, 0, 0, -1, -1335, 0, 0, 3, 1, 1107,
    4, 0, 0, -1, 1021, 4, 0, -1, 1, 833];
  var MOON_DIST = [0, 0, 1, 0, -20905355, 2, 0, -1, 0, -3699111, 2, 0, 0, 0, -2955968, 0, 0, 2, 0, -569925, 2, 0, -2, 0, 246158, 2, -1, 0, 0, -204586, 2, 0, 1, 0, -170733,
    2, -1, -1, 0, -152138, 0, 1, -1, 0, -129620, 1, 0, 0, 0, 108743, 0, 1, 1, 0, 104755, 0, 0, 1, -2, 79661, 0, 1, 0, 0, 48888];
  /** The Moon at an instant: the sublunar point (degrees, good to ~0.01 deg), distance in Earth radii, phase 0..1 (0 = new,
      0.5 = full), the lit fraction of the disc, and where the body points. `vec` is the direction to the Moon and `axes` its own
      frame, both in the frame of WT.vec: three rows giving its prime meridian (the mean centre of the near side), its north
      pole, and 90 W. */
  WT.moon = function (ms) {
    var d = ms / 86400000 - 10957.5, T = (d + 69.2 / 86400) / 36525;            // the lunar theory runs on dynamical time: UT + ~69 s
    var Lp = (218.3164477 + 481267.88123421 * T - 0.0015786 * T * T) * D2R, D = (297.8501921 + 445267.1114034 * T - 0.0018819 * T * T) * D2R;
    var M = (357.5291092 + 35999.0502909 * T) * D2R, Mp = (134.9633964 + 477198.8675055 * T + 0.0087414 * T * T) * D2R;
    var F = (93.2720950 + 483202.0175233 * T - 0.0036539 * T * T) * D2R, E = 1 - 0.002516 * T;
    function series(t, fn) {
      for (var s = 0, i = 0; i < t.length; i += 5) s += t[i + 4] * (t[i + 1] ? (t[i + 1] % 2 ? E : E * E) : 1) * fn(t[i] * D + t[i + 1] * M + t[i + 2] * Mp + t[i + 3] * F);
      return s;
    }
    var A1 = (119.75 + 131.849 * T) * D2R, A2 = (53.09 + 479264.290 * T) * D2R, A3 = (313.45 + 481266.484 * T) * D2R;
    var lam = Lp + (series(MOON_LON, Math.sin) + 3958 * Math.sin(A1) + 1962 * Math.sin(Lp - F) + 318 * Math.sin(A2)) * 1e-6 * D2R;
    var bet = (series(MOON_LAT, Math.sin) - 2235 * Math.sin(Lp) + 382 * Math.sin(A3) + 175 * Math.sin(A1 - F) + 175 * Math.sin(A1 + F) + 127 * Math.sin(Lp - Mp) - 115 * Math.sin(Lp + Mp)) * 1e-6 * D2R;
    var dist = (385000.56 + series(MOON_DIST, Math.cos) / 1000) / 6378.14;
    // ecliptic of date -> equator of date -> turning with the Earth -> the frame of WT.vec
    var e = (23.439 - 0.00000036 * d) * D2R, ce = Math.cos(e), se = Math.sin(e), th = (18.697374558 + 24.06570982441908 * d) * 15 * D2R, ct = Math.cos(th), st = Math.sin(th);
    function frame(x, y, z) { var ye = y * ce - z * se; return [x * ct + ye * st, y * se + z * ce, x * st - ye * ct]; }
    var cb = Math.cos(bet), v = frame(cb * Math.cos(lam), cb * Math.sin(lam), Math.sin(bet));
    // Cassini's laws: the pole leans 1.54 deg from the ecliptic pole, toward the descending node of the orbit, and the prime
    // meridian sits the mean argument of latitude F on from the node. Drawn this way the real librations come out by themselves.
    var Om = (125.0445479 - 1934.1362891 * T + 0.0020754 * T * T) * D2R, co = Math.cos(Om), so = Math.sin(Om), ci = Math.cos(1.54242 * D2R), si = Math.sin(1.54242 * D2R);
    var cf = Math.cos(F), sf = Math.sin(F), n = [-co, -so, 0], m = [ci * so, -ci * co, si];
    var axes = frame(cf * n[0] + sf * m[0], cf * n[1] + sf * m[1], sf * m[2]).concat(frame(-si * so, si * co, ci), frame(sf * n[0] - cf * m[0], sf * n[1] - cf * m[1], -cf * m[2]));
    var el = ((lam / D2R - WT.sun(ms).elon) % 360 + 360) % 360, psi = Math.acos(cb * Math.cos(el * D2R));      // elongation from the sun
    var ph = Math.atan2(23455 * Math.sin(psi), dist - 23455 * Math.cos(psi));                                 // phase angle; the sun is ~23455 Earth radii off
    return { lat: Math.asin(v[1]) / D2R, lon: Math.atan2(-v[2], v[0]) / D2R, dist: dist, vec: v, axes: axes, phase: el / 360, illum: (1 + Math.cos(ph)) / 2 };
  };

  // ---------- cities: [name, zone, lat, lon]; order is priority when several share an offset ----------
  WT.CITIES = [
    ['London', 'Europe/London', 51.51, -0.13], ['Paris', 'Europe/Paris', 48.86, 2.35], ['Geneva', 'Europe/Zurich', 46.20, 6.14],
    ['Cairo', 'Africa/Cairo', 30.04, 31.24], ['Moscow', 'Europe/Moscow', 55.76, 37.62], ['Dubai', 'Asia/Dubai', 25.20, 55.27],
    ['Karachi', 'Asia/Karachi', 24.86, 67.01], ['Dhaka', 'Asia/Dhaka', 23.81, 90.41], ['Bangkok', 'Asia/Bangkok', 13.76, 100.50],
    ['Singapore', 'Asia/Singapore', 1.35, 103.82], ['Hong Kong', 'Asia/Hong_Kong', 22.32, 114.17], ['Tokyo', 'Asia/Tokyo', 35.68, 139.69],
    ['Sydney', 'Australia/Sydney', -33.87, 151.21], ['Auckland', 'Pacific/Auckland', -36.85, 174.76], ['Nouméa', 'Pacific/Noumea', -22.27, 166.44],
    ['Honolulu', 'Pacific/Honolulu', 21.31, -157.86], ['Anchorage', 'America/Anchorage', 61.22, -149.90],
    ['Los Angeles', 'America/Los_Angeles', 34.05, -118.24], ['Denver', 'America/Denver', 39.74, -104.99], ['Chicago', 'America/Chicago', 41.88, -87.63],
    ['New York', 'America/New_York', 40.71, -74.01], ['Caracas', 'America/Caracas', 10.48, -66.90], ['Rio', 'America/Sao_Paulo', -22.91, -43.17],
    ['Noronha', 'America/Noronha', -3.85, -32.42], ['Azores', 'Atlantic/Azores', 37.74, -25.68], ['Midway', 'Pacific/Midway', 28.20, -177.37],
    ['San Francisco', 'America/Los_Angeles', 37.77, -122.42], ['Vancouver', 'America/Vancouver', 49.28, -123.12], ['Tijuana', 'America/Tijuana', 32.51, -117.04],
    ['Phoenix', 'America/Phoenix', 33.45, -112.07], ['Calgary', 'America/Edmonton', 51.05, -114.07], ['Houston', 'America/Chicago', 29.76, -95.37],
    ['Mexico City', 'America/Mexico_City', 19.43, -99.13], ['Guatemala', 'America/Guatemala', 14.63, -90.51], ['Miami', 'America/New_York', 25.76, -80.19],
    ['Toronto', 'America/Toronto', 43.65, -79.38], ['Bogotá', 'America/Bogota', 4.71, -74.07], ['Lima', 'America/Lima', -12.05, -77.04],
    ['Halifax', 'America/Halifax', 44.65, -63.57], ['La Paz', 'America/La_Paz', -16.50, -68.15], ['Santiago', 'America/Santiago', -33.45, -70.67],
    ['São Paulo', 'America/Sao_Paulo', -23.55, -46.63], ['Buenos Aires', 'America/Argentina/Buenos_Aires', -34.60, -58.38],
    ['S. Georgia', 'Atlantic/South_Georgia', -54.28, -36.51], ['Cape Verde', 'Atlantic/Cape_Verde', 14.93, -23.51],
    ['Dublin', 'Europe/Dublin', 53.35, -6.26], ['Lisbon', 'Europe/Lisbon', 38.72, -9.14], ['Reykjavik', 'Atlantic/Reykjavik', 64.15, -21.94], ['Accra', 'Africa/Accra', 5.60, -0.19],
    ['Berlin', 'Europe/Berlin', 52.52, 13.40], ['Madrid', 'Europe/Madrid', 40.42, -3.70], ['Rome', 'Europe/Rome', 41.90, 12.50], ['Lagos', 'Africa/Lagos', 6.52, 3.38],
    ['Athens', 'Europe/Athens', 37.98, 23.73], ['Johannesburg', 'Africa/Johannesburg', -26.20, 28.05], ['Helsinki', 'Europe/Helsinki', 60.17, 24.94],
    ['Istanbul', 'Europe/Istanbul', 41.01, 28.98], ['Nairobi', 'Africa/Nairobi', -1.29, 36.82], ['Riyadh', 'Asia/Riyadh', 24.71, 46.68],
    ['Baku', 'Asia/Baku', 40.41, 49.87], ['Tashkent', 'Asia/Tashkent', 41.30, 69.24], ['Bishkek', 'Asia/Bishkek', 42.87, 74.59],
    ['Jakarta', 'Asia/Jakarta', -6.21, 106.85], ['Hanoi', 'Asia/Ho_Chi_Minh', 21.03, 105.85], ['Shanghai', 'Asia/Shanghai', 31.23, 121.47],
    ['Beijing', 'Asia/Shanghai', 39.90, 116.41], ['Perth', 'Australia/Perth', -31.95, 115.86], ['Seoul', 'Asia/Seoul', 37.57, 126.98],
    ['Melbourne', 'Australia/Melbourne', -37.81, 144.96], ['Brisbane', 'Australia/Brisbane', -27.47, 153.03], ['Guam', 'Pacific/Guam', 13.44, 144.79],
    ['Solomon Is', 'Pacific/Guadalcanal', -9.43, 159.95], ['Fiji', 'Pacific/Fiji', -18.14, 178.44], ['Samoa', 'Pacific/Apia', -13.83, -171.77],
    ['Tonga', 'Pacific/Tongatapu', -21.14, -175.20], ['Kiritimati', 'Pacific/Kiritimati', 1.87, -157.43], ['Tahiti', 'Pacific/Tahiti', -17.53, -149.57],
    ['Pago Pago', 'Pacific/Pago_Pago', -14.28, -170.70], ['Gambier', 'Pacific/Gambier', -23.12, -134.97],
    // zones off the whole hour: shown as pips between the ring cities
    ['Delhi', 'Asia/Kolkata', 28.61, 77.21], ['Mumbai', 'Asia/Kolkata', 19.08, 72.88], ['Colombo', 'Asia/Colombo', 6.93, 79.86],
    ['Kathmandu', 'Asia/Kathmandu', 27.72, 85.32], ['Tehran', 'Asia/Tehran', 35.69, 51.39], ['Kabul', 'Asia/Kabul', 34.53, 69.17],
    ['Yangon', 'Asia/Yangon', 16.87, 96.20], ['Adelaide', 'Australia/Adelaide', -34.93, 138.60], ['Darwin', 'Australia/Darwin', -12.46, 130.84],
    ["St. John's", 'America/St_Johns', 47.56, -52.71], ['Marquesas', 'Pacific/Marquesas', -9.78, -139.03], ['Chatham Is', 'Pacific/Chatham', -43.95, -176.56]
  ].map(function (c) { return { name: c[0], tz: c[1], lat: c[2], lon: c[3] }; });

  /** Put an offset in hours onto the 24-slot ring: (-12, 12]. */
  WT.wrapOff = function (h) { h = ((h + 12) % 24 + 24) % 24 - 12; return h <= -12 + 1e-9 ? h + 24 : h; };

  /** One headline city per whole-hour slot, plus the off-hour cities, for an instant (so DST is honoured). */
  WT.zones = function (ms) {
    var slots = {}, all = {}, frac = [];
    WT.CITIES.forEach(function (c) {
      var off = WT.offsetMin(c.tz, ms), w = WT.wrapOff(off / 60);
      var e = { city: c, off: off, slot: w };
      if (off % 60 === 0) {
        if (!slots[w]) slots[w] = e;
        (all[w] = all[w] || []).push(c);
      } else if (!frac.some(function (f) { return f.slot === w; })) frac.push(e);
      else frac.filter(function (f) { return f.slot === w; })[0].also = (frac.filter(function (f) { return f.slot === w; })[0].also || []).concat(c);
    });
    var ring = Object.keys(slots).map(function (k) { return slots[k]; }).sort(function (a, b) { return a.slot - b.slot; });
    ring.forEach(function (e) { e.also = all[e.slot].filter(function (c) { return c !== e.city; }); });
    return { ring: ring, frac: frac };
  };

  /** Best city record for a zone id (falls back to a mid-latitude point on the zone's meridian). */
  var TZ_ALIAS = { 'Asia/Calcutta': 'Asia/Kolkata', 'Asia/Saigon': 'Asia/Ho_Chi_Minh', 'Asia/Katmandu': 'Asia/Kathmandu', 'Asia/Rangoon': 'Asia/Yangon',
    'America/Buenos_Aires': 'America/Argentina/Buenos_Aires', 'Europe/Kiev': 'Europe/Kyiv', 'Pacific/Samoa': 'Pacific/Pago_Pago', 'Asia/Dacca': 'Asia/Dhaka' };
  WT.cityFor = function (tz, ms) {
    tz = TZ_ALIAS[tz] || tz;
    for (var i = 0; i < WT.CITIES.length; i++) if (WT.CITIES[i].tz === tz) return WT.CITIES[i];
    var off = WT.offsetMin(tz, ms || Date.now());
    var south = /^(Australia|Antarctica)|Auckland|Sao_Paulo|Buenos|Santiago|Johannesburg|Maputo|Windhoek|Lima|La_Paz/.test(tz);
    return { name: tz.split('/').pop().replace(/_/g, ' '), tz: tz, lat: south ? -33 : 40, lon: off / 4, guessed: true };
  };
  // ---------- where the user is: two tiers ----------
  // Tier 1 (always, no prompt): the time zone from the device settings, mapped to that zone's city.
  // Tier 2 (only when asked): the browser's geolocation, rounded to ~1 km and remembered in this browser only.
  var LOC_KEY = 'wt.loc';
  WT.distKm = function (la1, lo1, la2, lo2) {
    var a = Math.sin((la2 - la1) * D2R / 2), b = Math.sin((lo2 - lo1) * D2R / 2), h = a * a + Math.cos(la1 * D2R) * Math.cos(la2 * D2R) * b * b;
    return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
  };
  function preciseCity(lat, lon) {
    var tz = WT.localTz(), base = WT.cityFor(tz), off = WT.offsetMin(tz, Date.now()), name = base.guessed ? 'My location' : base.name, best = 80;
    WT.CITIES.forEach(function (c) {          // borrow the name of a listed city if one is close by and keeps the same time
      var d = WT.distKm(lat, lon, c.lat, c.lon);
      if (d < best && WT.offsetMin(c.tz, Date.now()) === off) { best = d; name = c.name; }
    });
    return { name: name, tz: tz, lat: lat, lon: lon, precise: true };
  }
  WT.fmtCoord = function (c) { return Math.abs(c.lat).toFixed(2) + '\u00b0' + (c.lat < 0 ? 'S' : 'N') + ' ' + Math.abs(c.lon).toFixed(2) + '\u00b0' + (c.lon < 0 ? 'W' : 'E'); };
  /** The user's own place: the remembered precise fix if there is one for the current zone, otherwise the zone's city. */
  WT.localCity = function () {
    var tz = WT.localTz();
    try {
      var s = JSON.parse(localStorage.getItem(LOC_KEY));
      if (s && s.tz === tz && isFinite(s.lat) && isFinite(s.lon) && Math.abs(s.lat) <= 90 && Math.abs(s.lon) <= 180) return preciseCity(+s.lat, +s.lon);
    } catch (e) { }
    return WT.cityFor(tz);
  };
  /** Ask the browser for a position (this is what shows the permission prompt). Resolves to a city-like record. */
  WT.locate = function () {
    return new Promise(function (resolve, reject) {
      if (!navigator.geolocation) { reject(new Error('unsupported')); return; }
      navigator.geolocation.getCurrentPosition(function (pos) {
        var lat = Math.round(pos.coords.latitude * 100) / 100, lon = Math.round(pos.coords.longitude * 100) / 100;
        try { localStorage.setItem(LOC_KEY, JSON.stringify({ lat: lat, lon: lon, tz: WT.localTz() })); } catch (e) { }
        resolve(preciseCity(lat, lon));
      }, function (err) { reject(err); }, { enableHighAccuracy: false, timeout: 12000, maximumAge: 600000 });
    });
  };
  WT.forgetLocation = function () { try { localStorage.removeItem(LOC_KEY); } catch (e) { } };
  /** Sunrise and sunset as local clock hours for a place on the day around `ms`. */
  WT.sunTimes = function (city, ms) {
    var sun = WT.sun(ms), l = WT.local(city.tz, ms), ha = ((city.lon - sun.lon + 540) % 360) - 180, noon = l.hours - ha / 15;
    var c = (Math.sin(-0.833 * D2R) - Math.sin(city.lat * D2R) * Math.sin(sun.lat * D2R)) / (Math.cos(city.lat * D2R) * Math.cos(sun.lat * D2R));
    if (c >= 1) return { polar: 'night' }; if (c <= -1) return { polar: 'day' };
    var h = Math.acos(c) / D2R / 15, hm = function (x) { x = ((x % 24) + 24) % 24; var m = Math.round(x * 60) % 1440; return WT.pad(Math.floor(m / 60)) + ':' + WT.pad(m % 60); };
    return { rise: hm(noon - h), set: hm(noon + h) };
  };

  WT.findCity = function (q) {
    q = q.trim().toLowerCase(); if (!q) return [];
    var norm = function (s) { return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); };
    q = norm(q);
    var a = [], b = [];
    WT.CITIES.forEach(function (c) { var n = norm(c.name); if (n.indexOf(q) === 0) a.push(c); else if (n.indexOf(q) > 0 || c.tz.toLowerCase().indexOf(q.replace(/ /g, '_')) >= 0) b.push(c); });
    return a.concat(b);
  };

  // ---------- small helpers ----------
  WT.clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  WT.lerp = function (a, b, t) { return a + (b - a) * t; };
  WT.hex = function (h) { h = h.replace('#', ''); if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2]; return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]; };
  WT.mix = function (a, b, t) { a = WT.hex(a); b = WT.hex(b); return 'rgb(' + Math.round(a[0] + (b[0] - a[0]) * t) + ',' + Math.round(a[1] + (b[1] - a[1]) * t) + ',' + Math.round(a[2] + (b[2] - a[2]) * t) + ')'; };
  /** Piecewise-linear colour ramp: stops = [[x, '#hex'], ...] sorted by x. Returns {css, lum}. */
  WT.ramp = function (stops, x) {
    var i = 0; while (i < stops.length - 2 && x > stops[i + 1][0]) i++;
    var a = stops[i], b = stops[i + 1], t = WT.clamp((x - a[0]) / (b[0] - a[0]), 0, 1), A = WT.hex(a[1]), B = WT.hex(b[1]);
    var r = A[0] + (B[0] - A[0]) * t, g = A[1] + (B[1] - A[1]) * t, bl = A[2] + (B[2] - A[2]) * t;
    return { css: 'rgb(' + Math.round(r) + ',' + Math.round(g) + ',' + Math.round(bl) + ')', lum: (0.299 * r + 0.587 * g + 0.114 * bl) / 255 };
  };
  WT.SKY = [[-18, '#0a1429'], [-12, '#101c3a'], [-6, '#2a2f5c'], [-2.5, '#74487a'], [-0.5, '#d9744a'], [1.5, '#f0a35e'], [5, '#f6d7a0'], [11, '#a9d6f0'], [30, '#bfe3f6'], [60, '#d6eefb']];

  // ---------- page chrome: variant navigation ----------
  WT.VARIANTS = [
    ['index.html', 'Heritage', 'The refined classic'],
    ['chrono.html', 'Chrono', 'Flyback rattrapante chronograph'],
    ['orbit.html', 'Orbit', 'Travelling counter that circles the cities'],
    ['atelier.html', 'Atelier', 'Build your own dial'],
    ['nocturne.html', 'Nocturne', 'Lume, torch and repeater'],
    ['globe.html', 'Globe', 'WebGL Earth and Moon, VR and AR'],
    ['planisphere.html', 'Planisphere', 'Flat map and meeting planner'],
    ['worldtimer.html', 'Original', 'The first version']
  ];
  // ---------- embed mode: the page is shown inside another page's <iframe src="...?embed"> ----------
  // No nav or hint, sized by width rather than by window height, the wheel is left to the host page, and the page tells
  // its host how tall it wants to be. Pages with no fixed theme go transparent and follow the host's light/dark setting
  // (localStorage 'theme' = 'dark' | 'light' on the same origin, or a {type:'wt-theme', dark} message).
  WT.embed = /[?&]embed\b/.test(location.search) && window.parent !== window;
  WT.embedPost = function (msg) { if (WT.embed) { msg.page = location.pathname.split('/').pop() || 'index.html'; try { window.parent.postMessage(msg, '*'); } catch (e) { } } };
  WT.embedHeight = function (h) { WT.embedPost({ type: 'wt-embed', height: Math.ceil(h) }); };
  WT.embedAuto = function () {          // report the document's own height whenever it changes
    var last = 0, send = function () { var h = document.body.getBoundingClientRect().height; if (Math.abs(h - last) > 0.5) { last = h; WT.embedHeight(h); } };
    if (window.ResizeObserver) new ResizeObserver(send).observe(document.body);
    window.addEventListener('load', send); send();
  };
  if (WT.embed) (function () {
    var root = document.documentElement, fixed = root.hasAttribute('data-theme');      // Nocturne, Globe and Planisphere are always dark
    root.classList.add('embed'); if (fixed) root.classList.add('embed-dark');
    function theme(dark) { if (!fixed) root.setAttribute('data-theme', dark ? 'dark' : 'light'); }
    var t = null; try { t = localStorage.getItem('theme'); } catch (e) { }
    theme(t === 'dark' || (t !== 'light' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches));
    window.addEventListener('message', function (ev) { if (ev.source === window.parent && ev.data && ev.data.type === 'wt-theme') theme(!!ev.data.dark); });
  })();

  WT.nav = function (current, ownHeight) {
    if (WT.embed) { if (!ownHeight) WT.embedAuto(); return null; }
    var nav = document.createElement('nav');
    nav.className = 'wt-nav'; nav.setAttribute('aria-label', 'World Timer variants');
    WT.VARIANTS.forEach(function (v) {
      var a = document.createElement('a');
      a.href = v[0]; a.textContent = v[1]; a.title = v[2];
      if (v[0] === current) a.setAttribute('aria-current', 'page');
      nav.appendChild(a);
    });
    document.body.appendChild(nav);
    return nav;
  };
})();
