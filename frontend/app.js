/* ========= Small helpers ========= */
const $ = (id) => document.getElementById(id);

let tempChart, flowChart;
const DAY = 24*60*60*1000;
const daysAgoISO = (n) => new Date(Date.now() - n*DAY).toISOString();

const metIcon = (code) => {
  if (code == null) return "❓";
  if ([0, 1].includes(code)) return "☀️";
  if ([2, 3].includes(code)) return "⛅";
  if ([5, 6, 7].includes(code)) return "🌫️";
  if ([8, 9,10,11,12].includes(code)) return "🌧️";
  if ([14,15].includes(code)) return "🌨️";
  if ([30,31].includes(code)) return "⛈️";
  return "❓";
};
const arrow = (deg=0)=>["↑","↗","→","↘","↓","↙","←","↖"][Math.round(((deg%360)+360)%360/45)%8];

const MS_TO_MPH = 2.23693629;
const toMph = (v) => v==null ? null : v * MS_TO_MPH; // keep decimals; round on print

const localDayKey = (date) =>
  new Date(date).toLocaleDateString("en-CA"); // YYYY-MM-DD in local time

function setActive(groupId, days) {
  const g = document.getElementById(groupId);
  if (!g) return;
  [...g.querySelectorAll('button[data-days]')]
    .forEach(b => b.classList.toggle('active', b.dataset.days === String(days)));
}

function since(d) {
  const sec = Math.max(0, (Date.now() - d.getTime())/1000);
  if (sec < 90) return `${Math.round(sec)}s ago`;
  const min = sec/60; if (min < 90) return `${Math.round(min)}m ago`;
  const hr = min/60; if (hr < 36) return `${Math.round(hr)}h ago`;
  const dd = hr/24; return `${Math.round(dd)}d ago`;
}

/* ========= Weather helpers ========= */

// Aggregate hourly into local-day buckets (mm total + max winds)
function bucketHourly(hourly) {
  const map = new Map(); // key: 'YYYY-MM-DD' -> { mm, maxWind, maxGust, hasPrecip }
  for (const h of hourly) {
    const t = new Date(h.time);
    const k = localDayKey(t);
    const cur = map.get(k) || { mm:0, maxWind:0, maxGust:0, hasPrecip:false };
    cur.mm += Number(h.totalPrecipAmount || 0);
    cur.maxWind = Math.max(cur.maxWind, Number(h.windSpeed10m || 0));
    cur.maxGust = Math.max(cur.maxGust, Number(h.windGustSpeed10m || 0), Number(h.max10mWindGust || 0));
    if (h.totalPrecipAmount != null) cur.hasPrecip = true;
    map.set(k, cur);
  }
  return map;
}

// Try common daily code field names, then fall back to anything “significant…code”
function resolveDailyWxCode(d) {
  const candidates = [
    'significantWeatherCode', 'daySignificantWeatherCode',
    'significantWeatherCodeDay', 'significantWeatherCodeMostLikely',
    'weatherCode', 'wxCode'
  ];
  for (const k of candidates) {
    const v = d?.[k];
    if (v !== undefined && v !== null) return v;
  }
  for (const [k, v] of Object.entries(d || {})) {
    if (/significant.*code/i.test(k) && v != null) return v;
  }
  return null;
}
function resolveDailyPrecipMm(d) {
  const mmKeys = [
    'totalPrecipAmount', 'precipitationAmount', 'totalPrecipitationAmount',
    'precipAmount', 'totalPrecipMm'
  ];
  for (const k of mmKeys) if (Number.isFinite(d?.[k])) return d[k];
  return 0;
}
function resolveDailyWindMaxMph(d) {
  const spdKeys = ['max10mWindSpeed','windSpeed10mMax','maxWindSpeed10m','windSpeedMax10m'];
  for (const k of spdKeys) if (Number.isFinite(d?.[k])) return d[k];
  const g = resolveDailyGustMaxMph(d);
  return Number.isFinite(g) ? g : 0;
}
function resolveDailyGustMaxMph(d) {
  const gustKeys = ['max10mWindGust','windGustSpeed10mMax','maxWindGustSpeed10m','windGust10mMax'];
  for (const k of gustKeys) if (Number.isFinite(d?.[k])) return d[k];
  return undefined; // optional
}
const dayName = (dt)=> new Date(dt).toLocaleDateString("en-GB",{weekday:"short"});

/* ========= Temps ========= */
async function loadTemps(days = 10) {
  const elRiverNow = document.getElementById('riverNow');
  const elAirNow = document.getElementById('airNow');
  const elUpdated = document.getElementById('riverUpdated');
  const titleEl = document.getElementById('tempTitle');

  const parseTime = (s) => {
    if (!s) return null;
    s = String(s).trim().replace(/^"|"$/g, '');
    // Compact UTC: YYYYMMDDHHMMSS(Z)
    let m = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(Z)?$/);
    if (m) return new Date(Date.UTC(+m[1], +m[2]-1, +m[3], +m[4], +m[5], +m[6]));
    // Epochs
    if (/^\d{10}(\.\d+)?$/.test(s)) return new Date(parseFloat(s) * 1000);
    if (/^\d{13}$/.test(s))         return new Date(parseInt(s, 10));
    // ISO-ish "YYYY-MM-DD HH:mm(:ss) [UTC]"
    m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)(?:\s*(UTC|GMT))?$/i);
    if (m) return new Date(`${m[1]}T${m[2]}Z`);
    const d = new Date(s);
    return isNaN(d) ? null : d;
  };

  const parseCsv = (txt) => {
    const clean = txt.replace(/^\uFEFF/, '').trim();
    if (!clean) return [];
    const lines = clean.split(/\r?\n/).filter(Boolean);
    if (!lines.length) return [];
    const firstLine = lines[0];
    const delim = (firstLine.match(/,/g)?.length || 0) >= (firstLine.match(/;/g)?.length || 0) ? ',' : ';';
    const startIdx = /date/i.test(firstLine) ? 1 : 0;

    const out = [];
    for (let i = startIdx; i < lines.length; i++) {
      const parts = lines[i].split(delim).map(x => x.trim());
      if (parts.length < 3) continue;
      const t = parseTime(parts[0]); if (!t) continue;
      const airRaw = parts[1], riverRaw = parts[2];
      const air   = /^\s*(nan|NaN)?\s*$/.test(airRaw)   ? undefined : parseFloat(airRaw);
      const river = /^\s*(nan|NaN)?\s*$/.test(riverRaw) ? undefined : parseFloat(riverRaw);
      if (!isFinite(river)) continue;
      out.push({ t, air: isFinite(air) ? air : undefined, river });
    }
    return out.sort((a,b) => a.t - b.t);
  };

  async function fetchCsv(freq /* '5m' | '1h' */) {
    const url = freq === '1h' ? '/api/csv/shiplake?freq=1h' : '/api/csv/shiplake';
    const res = await fetch(url, { cache: 'no-store' });
    const raw = await res.text();
    if (!res.ok) throw new Error(`CSV ${freq} HTTP ${res.status}`);
    return parseCsv(raw);
  }

  // 1) Try 5-minute file first
  let source = '5-minute', all = await fetchCsv('5m');

  console.info('[temps]',
    'rows:', all.length,
    'first:', all[0]?.t?.toISOString(),
    'last:',  all.at?.(-1)?.t?.toISOString()
  );

  // If the available span is shorter than requested, fall back to hourly
  const spanDays = all.length ? (all[all.length-1].t - all[0].t) / DAY : 0;
  if (spanDays + 0.1 < days) {
    console.info('Falling back to hourly');
    try {
      const hourly = await fetchCsv('1h');
      if (hourly.length) { all = hourly; source = 'hourly'; }
    } catch (_) { /* ignore, keep 5m if hourly fails */ }
  }

  if (!all.length) {
    elRiverNow.textContent = 'No data';
    elAirNow.textContent = '—';
    elUpdated.textContent = '—';
    return;
  }

  // 2) Cut window relative to the LAST timestamp in the dataset (not "now")
  const endMs = all[all.length - 1].t.getTime();
  const cutMs = endMs - days * DAY;
  const pts = all.filter(p => p.t.getTime() >= cutMs);

  console.info('[pts]',
    'rows:', pts.length,
    'first:', pts[0]?.t?.toISOString(),
    'last:',  pts.at?.(-1)?.t?.toISOString()
  );

  if (!pts.length) {
    elRiverNow.textContent = 'No data';
    elAirNow.textContent = '—';
    elUpdated.textContent = '—';
    return;
  }

  // 3) Update "Now" panel from the last point
  const last = pts[pts.length - 1];
  elRiverNow.textContent = `${last.river.toFixed(1)}°C`;
  elAirNow.textContent   = last.air != null ? `${last.air.toFixed(1)}°C` : '—';
  elUpdated.textContent  = since(last.t);

  // 4) Title shows requested range + data source used (optional)
  titleEl.textContent = `Temperatures (last ${days} days${source === 'hourly' ? ' • hourly data' : ''})`;

  // 5) Render chart with explicit x window (ms)
  const xMin = pts[0].t.getTime();
  const xMax = pts[pts.length - 1].t.getTime();

  tempChart?.destroy();
  tempChart = new Chart(document.getElementById('tempChart'), {
    type: 'line',
    data: {
      datasets: [
        { label: 'River °C', data: pts.map(p => ({ x: p.t.getTime(), y: p.river })) },
        { label: 'Air °C',   data: pts.filter(p => p.air != null).map(p => ({ x: p.t.getTime(), y: p.air })) },
      ]
    },
    options: {
      animation: false, parsing: false, responsive: true,
      plugins: { legend: { position: 'bottom' }, decimation: { enabled: true, algorithm: 'min-max' } },
      interaction: { intersect: false, mode: 'nearest' },
      scales: {
        x: { type: 'time', min: xMin, max: xMax, time: { unit: days <= 2 ? 'hour' : 'day' } },
        y: { title: { display: true, text: '°C' } }
      }
    }
  });

  setActive('tempRanges', days);
}

/* ========= Flow ========= */
async function loadFlow(days = 14) {
  const FLOW_MEASURES = [
    {
      key: 'reading',
      label: 'Reading',
      measure: '2200TH-flow--Mean-15_min-m3_s',
      nowId: 'flowNowReading',
      updatedId: 'flowUpdatedReading'
    },
    {
      key: 'maidenhead',
      label: 'Maidenhead',
      measure: '2604TH-flow--i-15_min-m3_s',
      nowId: 'flowNowMaidenhead',
      updatedId: 'flowUpdatedMaidenhead'
    }
  ];

  const sinceISO = new Date(Date.now() - days * DAY).toISOString();
  const estLimit = Math.ceil(days * 96 * 1.2); // ~15-min samples per day with buffer

  async function fetchMeasure(m) {
    const url = `/api/ea/flow?measure=${encodeURIComponent(m.measure)}&since=${encodeURIComponent(sinceISO)}&limit=${estLimit}`;

    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${m.label} flow HTTP ${res.status}`);

    const data = await res.json();

    const items = (data.items || [])
      .map(r => ({ t: new Date(r.dateTime), v: Number(r.value) }))
      .filter(r => Number.isFinite(r.v) && !Number.isNaN(r.t.getTime()))
      .sort((a, b) => a.t - b.t);

    if (!items.length) return { ...m, items: [], pts: [] };

    // Anchor this station to its newest reading
    const endMs = items[items.length - 1].t.getTime();
    const cutMs = endMs - days * DAY;
    const pts = items.filter(p => p.t.getTime() >= cutMs);

    return { ...m, items, pts };
  }

  let series;
  try {
    series = await Promise.all(FLOW_MEASURES.map(fetchMeasure));
  } catch (e) {
    console.error('EA fetch failed', e);

    for (const m of FLOW_MEASURES) {
      const nowEl = document.getElementById(m.nowId);
      const updatedEl = document.getElementById(m.updatedId);
      if (nowEl) nowEl.textContent = 'Unavailable';
      if (updatedEl) updatedEl.textContent = '—';
    }

    return;
  }

  // Update the “now” panels
  for (const s of series) {
    const nowEl = document.getElementById(s.nowId);
    const updatedEl = document.getElementById(s.updatedId);

    if (!s.pts.length) {
      if (nowEl) nowEl.textContent = 'No data';
      if (updatedEl) updatedEl.textContent = '—';
      continue;
    }

    const last = s.pts[s.pts.length - 1];
    if (nowEl) nowEl.textContent = `${last.v.toFixed(1)} m³/s`;
    if (updatedEl) updatedEl.textContent = since(last.t);
  }

  const populated = series.filter(s => s.pts.length);
  if (!populated.length) {
    document.getElementById('flowTitle').textContent = `Flow rate (last ${days} days)`;
    flowChart?.destroy();
    setActive('flowRanges', days);
    return;
  }

  // Use the overall min/max across both stations, so both lines share the same x-axis
  const allPts = populated.flatMap(s => s.pts);
  const xMin = Math.min(...allPts.map(p => p.t.getTime()));
  const xMax = Math.max(...allPts.map(p => p.t.getTime()));

  document.getElementById('flowTitle').textContent = `Flow rate — Reading and Maidenhead (last ${days} days)`;

  flowChart?.destroy();
  flowChart = new Chart(document.getElementById('flowChart'), {
    type: 'line',
    data: {
      datasets: populated.map(s => ({
        label: `${s.label} flow (m³/s)`,
        data: s.pts.map(p => ({ x: p.t.getTime(), y: p.v }))
      }))
    },
    options: {
      animation: false,
      parsing: false,
      responsive: true,
      plugins: {
        legend: { position: 'bottom' },
        decimation: { enabled: true, algorithm: 'min-max' }
      },
      interaction: { intersect: false, mode: 'nearest' },
      scales: {
        x: {
          type: 'time',
          min: xMin,
          max: xMax,
          time: { unit: days <= 2 ? 'hour' : 'day' }
        },
        y: {
          title: { display: true, text: 'm³/s' }
        }
      }
    }
  });

  setActive('flowRanges', days);
}


/* ========= EDM ========= */
async function loadEDM() {
  try {
    const res = await fetch('/api/tw/status?site=Wargrave', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const json = await res.json();
    const item = (json.items && json.items[0]) || json[0] || json;

    if (!item) {
      $('edmStatus').textContent = 'No data';
      $('edmDetail').textContent = 'No Thames Water record found';
      window._sewageActive = false;
      window.dispatchEvent(new CustomEvent('edm-change', { detail: { active: false }}));
      return;
    }

    const status = item.AlertStatus || item.alertStatus || item.status || '—';

    const start =
      item.MostRecentDischargeAlertStart ||
      item.mostRecentDischargeAlertStart ||
      item.startTime ||
      item.LastStart ||
      item.lastStart ||
      null;

    const stop =
      item.MostRecentDischargeAlertStop ||
      item.mostRecentDischargeAlertStop ||
      item.stopTime ||
      item.LastStop ||
      item.lastStop ||
      null;

    const changed =
      item.StatusChanged ||
      item.statusChanged ||
      item.lastUpdated ||
      null;

    const past48 =
      item.AlertPast48Hours ??
      item.alertPast48Hours ??
      null;

    const active =
      /discharging/i.test(String(status)) &&
      !/not discharging/i.test(String(status));

    if (active) {
      $('sewageCard').classList.add('alert');
    } else {
      $('sewageCard').classList.remove('alert');
    }

    $('edmStatus').textContent =
      active ? 'Discharging' : String(status).replace(/\b\w/g, c => c.toUpperCase());

    let detail = '';

    if (active && start) {
      detail = `Event started ${new Date(start).toLocaleString()}`;
    } else if (start && stop) {
      detail = `Last event ${new Date(start).toLocaleString()} – ${new Date(stop).toLocaleString()}`;
    } else if (stop) {
      detail = `Last event ended ${new Date(stop).toLocaleString()}`;
    } else if (changed) {
      detail = `Status changed ${new Date(changed).toLocaleString()}`;
    } else if (past48 === true) {
      detail = 'Discharge recorded in past 48 hours';
    } else if (past48 === false) {
      detail = 'No discharge recorded in past 48 hours';
    } else {
      detail = 'No recent event info';
    }

    $('edmDetail').textContent = detail;

    window._sewageActive = active;
    window.dispatchEvent(new CustomEvent('edm-change', { detail: { active }}));
  } catch (e) {
    console.error('EDM load failed', e);

    $('edmStatus').textContent = 'Unavailable';
    $('edmDetail').textContent = 'Check later';

    if ($('sewageCard')) $('sewageCard').classList.remove('alert');

    window._sewageActive = false;
    window.dispatchEvent(new CustomEvent('edm-change', { detail: { active: false }}));
  }
}


/* ========= Weather (Met Office proxy) ========= */
async function loadWeather(lat = 51.50144, lon = -0.870961) {
  let data;
  try {
    const res = await fetch(`/api/metoffice?lat=${lat}&lon=${lon}`, { cache: "no-store" });
    data = await res.json();
  } catch (e) {
    console.error("Met Office fetch failed", e);
    return;
  }

  const hourly = data?.hourly?.features?.[0]?.properties?.timeSeries || [];
  const daily  = data?.daily?.features?.[0]?.properties?.timeSeries || [];

  // ----- Current (first future hourly step) -----
  const now = Date.now();
  const hNext = hourly.find(h => new Date(h.time).getTime() >= now) || hourly[0];
  if (hNext) {
    const windMph = toMph(hNext.windSpeed10m ?? 0);
    const gustMph = toMph(hNext.windGustSpeed10m ?? null);
    const curHtml = `
      <div class="big">${metIcon(hNext.significantWeatherCode)} ${Math.round(hNext.screenTemperature)}°C</div>
      <div class="muted">
        Wind ${Math.round(windMph ?? 0)}${gustMph?`/${Math.round(gustMph)}`:""} mph ${arrow(hNext.windDirectionFrom10m ?? 0)}
        · Precip ${(hNext.totalPrecipAmount ?? 0).toFixed(1)} mm
      </div>`;
    document.getElementById("wx-current").innerHTML = curHtml;
  }

  // Precompute hourly aggregates by local day
  const buckets = bucketHourly(hourly);

  // ----- Daily (start today, 6 days) -----
  const startLocalMidnight = new Date(); startLocalMidnight.setHours(0,0,0,0);
  const dailyFromToday = daily
    .filter(d => new Date(d.time).getTime() >= startLocalMidnight.getTime())
    .slice(0, 6);

  document.getElementById("wx-daily").innerHTML = dailyFromToday.map(d => {
    // Icon: use day code (fallback to night code if needed)
    const code = resolveDailyWxCode(d) ?? d.nightSignificantWeatherCode ?? null;

    // Rain: prefer summed mm from hourly (if we have that day), otherwise show probability
    const k = localDayKey(d.time);
    const agg = buckets.get(k);
    const mm = agg?.hasPrecip ? agg.mm : null; // show only if hourly covers that day
    const prob = d.dayProbabilityOfPrecipitation ?? d.dayProbabilityOfRain ?? null;

    // Wind/Gust: prefer hourly max; otherwise midday values
    const windMps = agg ? agg.maxWind : (d.midday10MWindSpeed ?? d.midnight10MWindSpeed ?? 0);
    const gustMps = agg ? agg.maxGust : (d.midday10MWindGust ?? d.midnight10MWindGust ?? null);

    const windMph = toMph(windMps);
    const gustMph = toMph(gustMps);

    return `
      <div class="wx-day">
        <div class="d">${dayName(d.time)}</div>
        <div class="ico">${metIcon(code)}</div>
        ${mm != null
          ? `<div class="row"><span>Rain</span><span>${mm.toFixed(1)} mm</span></div>`
          : `<div class="row"><span>Prob</span><span>${prob != null ? Math.round(prob) : 0}%</span></div>`
        }
        <div class="row"><span>Wind</span><span>${Math.round(windMph ?? 0)}${gustMph?`/${Math.round(gustMph)}`:""} mph</span></div>
      </div>
    `;
  }).join("");

  // ----- Hourly (next 24h) -----
  const end = now + 24*60*60*1000;
  const next24 = hourly.filter(h => {
    const t = new Date(h.time).getTime();
    return t >= now && t < end;
  });
  document.getElementById("wx-hourly").innerHTML = next24.map(h => {
    const ws = toMph(h.windSpeed10m ?? 0);
    const wg = toMph(h.windGustSpeed10m ?? null);
    return `
      <div class="wx-hour">
        <div>${new Date(h.time).toLocaleTimeString("en-GB",{hour:"2-digit",minute:"2-digit"})}</div>
        <div class="ico">${metIcon(h.significantWeatherCode)}</div>
        <div>
          <span class="badge blue">${Math.round(h.probOfPrecipitation ?? 0)}%</span>
          <span class="badge green">${(h.totalPrecipAmount ?? 0).toFixed(1)} mm</span>
        </div>
        <div>${Math.round(ws)}${wg?`/${Math.round(wg)}`:""} mph ${arrow(h.windDirectionFrom10m ?? 0)}</div>
      </div>
    `;
  }).join("");
}


async function loadBoards(centerReach = "Shiplake Lock to Marsh Lock") {
  const el = document.getElementById('boardsRow');
  if (!el) return;

  // Helpers
  const cap = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  const cleanLabel = (s) => (s || "").replace(/\s*Lock\b/gi, "").trim();
  const reachKey = (s) => (s || "")
      .toLowerCase()
      .replace(/\s*lock\b/g, "")     // drop 'lock'
      .replace(/[^\w]+/g, " ")       // collapse punctuation/dashes
      .trim();

  const statusPhrase = (status, trend) => {
    const base = status === "red" ? "Strong stream"
               : status === "yellow" ? "Caution stream"
               : "Normal";
    return trend ? `${base} · ${trend}` : base;
  };

  let data = [];
  try {
    const res = await fetch('/api/ea/boards?ts=' + Date.now(), { cache: 'no-store' });
    data = await res.json();
    if (!Array.isArray(data)) data = [];
  } catch (e) {
    console.error('boards load failed', e);
    el.innerHTML = `<div class="boards-error">Couldn’t retrieve boards info.</div>`;
    return;
  }

  if (!data.length) {
    el.innerHTML = `<div class="boards-error">No boards data available.</div>`;
    return;
  }

  // Normalise rows
  const rows = data.map(r => {
    const reach = String(r.Reach ?? r.reach ?? '').trim();
    const from  = String(r.FromLock ?? r.from ?? '').trim();
    const to    = String(r.ToLock ?? r.to ?? '').trim();
    const status= String(r.Status ?? r.status ?? 'green').toLowerCase();
    const trend = (r.Trend ?? r.trend ?? null)?.toString().toLowerCase() || null;
    return { reach, from, to, status, trend };
  });

  // Find index of the centre reach with tolerant matching
  const wantKey = reachKey(centerReach);
  let idx = rows.findIndex(r => reachKey(r.reach) === wantKey);

  if (idx < 0) {
    // Try matching by From/To pair
    idx = rows.findIndex(r => reachKey(`${r.from} to ${r.to}`) === wantKey);
  }
  if (idx < 0) {
    // Fuzzy: allow either end to match (still ignoring "lock")
    idx = rows.findIndex(r => {
      const k = reachKey(r.reach);
      return k.includes(reachKey("Shiplake")) && k.includes(reachKey("Marsh"));
    });
  }

  // Choose window around the target; fall back to the first slice if no match
  const total = rows.length;
  const windowSize = Math.min(12, total);        // up to ~12 boxes
  let start = Math.max(0, (idx >= 0 ? idx - Math.floor(windowSize/2) : 0));
  if (start + windowSize > total) start = Math.max(0, total - windowSize);

  const view = rows.slice(start, start + windowSize);

  const iconFor = (status, trend) => {
    const arrow = trend === 'increasing' ? '↗' : trend === 'decreasing' ? '↘' : '→';
    const colourClass = status === 'red' ? 'red' : status === 'yellow' ? 'yellow' : 'green';
    return { arrow, colourClass };
  };

  el.innerHTML = view.map(r => {
    const { arrow, colourClass } = iconFor(r.status, r.trend);
    // Clean visible label: remove 'Lock'
    const label = r.reach
      ? cleanLabel(r.reach)
      : [cleanLabel(r.from), cleanLabel(r.to)].filter(Boolean).join(' to ') || 'Unknown reach';

    const desc = cap(statusPhrase(r.status, r.trend));
    const title = `${label}\nStatus: ${r.status}${r.trend ? `, ${r.trend}` : ''}`;

    return `
      <div class="board ${colourClass}" role="listitem" title="${title}">
        <div class="reach">${label}</div>
        <div class="desc">${desc}</div>
        <div class="state">
          <span class="dot"></span>
          <span class="arrow">${arrow}</span>
        </div>
      </div>`;
  }).join('');

  console.info('[boards] centred at index', idx, 'showing', view.length, 'tiles');
}





/* ========= Santa hat helper (kept) ========= */
function ensureSantaHat() {
  const brand = document.querySelector('.brand');
  if (!brand) return;

  let hat = document.getElementById('santa-hat');
  if (!hat) {
    hat = document.createElement('img');
    hat.id = 'santa-hat';
    hat.className = 'hat';
    hat.alt = '';
    hat.decoding = 'async';
    const svg = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 140 100">
  <defs>
    <linearGradient id="r" x1="0" x2="0" y1="0" y2="1">
      <stop offset="0" stop-color="#e53935"/>
      <stop offset="1" stop-color="#b71c1c"/>
    </linearGradient>
  </defs>
  <path d="M12 82 C 18 35, 70 8, 128 20 C 85 35, 66 55, 52 82 Z" fill="url(#r)"/>
  <rect x="8" y="78" width="124" height="18" rx="9" ry="9" fill="#ffffff"/>
  <circle cx="120" cy="26" r="12" fill="#ffffff"/>
</svg>`;
    hat.src = 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
    brand.appendChild(hat);
  }
}


function loadSunMoon() {
  const LAT = 51.50144;
  const LON = -0.870961;
  const TZ = 'Europe/London';

  const $sm = id => document.getElementById(id);

  if (!window.SunCalc) {
    console.error('[SunMoon] SunCalc library failed to load');
    $sm('fullMoonDetail').textContent = 'Astronomy data unavailable';
    return;
  }

  const now = new Date();

  // Always calculate and display dates using UK local time
  const ukParts = date => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: TZ,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      hourCycle: 'h23'
    }).formatToParts(date);

    const values = Object.fromEntries(
      parts.filter(p => p.type !== 'literal')
           .map(p => [p.type, Number(p.value)])
    );

    return {
      year: values.year,
      month: values.month,
      day: values.day,
      hour: values.hour
    };
  };

  const formatTime = date =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: TZ,
      hour: '2-digit',
      minute: '2-digit'
    }).format(date);

  const formatDate = date =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: TZ,
      weekday: 'short',
      day: 'numeric',
      month: 'short'
    }).format(date);

  // Use noon UTC to represent the correct UK calendar date.
  // This avoids problems around midnight and DST.
  const today = ukParts(now);

  const dayAt = offset =>
    new Date(Date.UTC(
      today.year,
      today.month - 1,
      today.day + offset,
      12, 0, 0
    ));

  // -------- SUNRISE --------

  const todaySun = SunCalc.getTimes(dayAt(0), LAT, LON);
  const tomorrowSun = SunCalc.getTimes(dayAt(1), LAT, LON);

  // Show today's sunrise until 9am UK time.
  const sunriseIsTomorrow = today.hour >= 9;

  const sunrise = sunriseIsTomorrow
    ? tomorrowSun.sunrise
    : todaySun.sunrise;

  $sm('sunriseTime').textContent = formatTime(sunrise);
  $sm('sunriseDay').textContent =
    sunriseIsTomorrow ? 'Tomorrow' : 'Today';

  // -------- SUNSET --------

  // Show today's sunset until it has passed.
  const sunsetIsTomorrow = now >= todaySun.sunset;

  const sunset = sunsetIsTomorrow
    ? tomorrowSun.sunset
    : todaySun.sunset;

  $sm('sunsetTime').textContent = formatTime(sunset);
  $sm('sunsetDay').textContent =
    sunsetIsTomorrow ? 'Tomorrow' : 'Today';

  // -------- NEXT FULL MOON --------


  
  // -------- FULL MOON & SUGGESTED VIEWING --------

  const moonDateEl = document.getElementById('fullMoonDate');
  const moonDetailEl = document.getElementById('fullMoonDetail');
  const moonriseEl = document.getElementById('moonriseTime');
  const visibleEl = document.getElementById('moonVisibleTime');
  const noteEl = document.getElementById('moonViewingNote');

  const MIN_MOON_ALTITUDE = 15; // Degrees above horizon

  if (!window.Astronomy) {
    console.error('[SunMoon] Astronomy Engine failed to load');
    moonDateEl.textContent = 'Unavailable';
    moonDetailEl.textContent = 'Astronomy library unavailable';
    moonriseEl.textContent = '—';
    visibleEl.textContent = '—';
    noteEl.textContent = 'Please check browser console';
    return;
  }

  // Accurate full moon: ecliptic longitude difference = 180 degrees.
  const phaseResult = Astronomy.SearchMoonPhase(180, now, 40);

  if (!phaseResult) {
    moonDateEl.textContent = 'Unavailable';
    moonDetailEl.textContent = 'Could not calculate full moon';
    moonriseEl.textContent = '—';
    visibleEl.textContent = '—';
    noteEl.textContent = '';
    return;
  }

  const fullMoon = phaseResult.date;

  moonDateEl.textContent =
    `${formatDate(fullMoon)} · ${formatTime(fullMoon)}`;

  // Countdown to the actual full moon.
  const remainingMs = fullMoon.getTime() - now.getTime();
  const remainingHours = Math.ceil(remainingMs / 3600000);
  const remainingDays = Math.ceil(remainingMs / 86400000);

  let countdown;

  if (remainingHours <= 1) {
    countdown = 'Less than an hour away';
  } else if (remainingHours < 24) {
    countdown = `In ${remainingHours} hours`;
  } else if (remainingDays === 1) {
    countdown = 'Tomorrow';
  } else {
    countdown = `In ${remainingDays} days`;
  }

  moonDetailEl.textContent = countdown;

  // -------- CHOOSE THE VIEWING EVENING --------

  // If the full moon occurs before noon UK time,
  // suggest the preceding evening.
  // Otherwise suggest the same evening.
  //
  // This keeps the chosen swim evening reasonably close
  // to the full moon itself.

  const moonUK = ukParts(fullMoon);
  const viewingDayOffset = moonUK.hour < 12 ? -1 : 0;

  // Noon UTC on the chosen calendar date.
  // Safe for the UK's BST/GMT clock changes.
  const viewingDay = new Date(Date.UTC(
    moonUK.year,
    moonUK.month - 1,
    moonUK.day + viewingDayOffset,
    12, 0, 0
  ));

  const viewingDate = date =>
    `${formatDate(date)}, ${formatTime(date)}`;

  // -------- MOON ALTITUDE --------

  function moonAltitude(date) {
    return SunCalc.getMoonPosition(
      date, LAT, LON
    ).altitude * 180 / Math.PI;
  }

  // Find the first time the moon rises through a given
  // altitude, using five-minute samples and interpolation.

  function upwardCrossing(start, end, targetDegrees) {
    const stepMs = 5 * 60 * 1000;

    let previous = start.getTime();
    let previousAltitude = moonAltitude(new Date(previous));

    for (
      let current = previous + stepMs;
      current <= end.getTime();
      current += stepMs
    ) {
      const currentAltitude = moonAltitude(new Date(current));

      if (
        previousAltitude < targetDegrees &&
        currentAltitude >= targetDegrees
      ) {
        const fraction =
          (targetDegrees - previousAltitude) /
          (currentAltitude - previousAltitude);

        return new Date(
          previous + fraction * (current - previous)
        );
      }

      previous = current;
      previousAltitude = currentAltitude;
    }

    return null;
  }

  const HOUR = 60 * 60 * 1000;

  // Search from lunchtime on the viewing day through
  // the following early morning.
  const searchStart = viewingDay;
  const searchEnd = new Date(
    viewingDay.getTime() + 16 * HOUR
  );

  const moonrise = upwardCrossing(
    searchStart, searchEnd, 0
  );

  const altitude15 = moonrise
    ? upwardCrossing(
        new Date(moonrise.getTime() + 5 * 60000),
        searchEnd,
        MIN_MOON_ALTITUDE
      )
    : null;

  // -------- TWILIGHT --------

  // SunCalc dusk is the end of civil twilight
  // (Sun approximately 6 degrees below horizon).
  const sunTimes = SunCalc.getTimes(
    viewingDay, LAT, LON
  );

  const dusk = sunTimes.dusk;

  // Earliest proposed viewing time must satisfy both:
  // - Moon >= 15 degrees
  // - Civil twilight has ended

  const suggestedTime = altitude15 &&
    !Number.isNaN(dusk.getTime())
      ? new Date(Math.max(
          altitude15.getTime(),
          dusk.getTime()
        ))
      : null;

  // -------- DISPLAY --------

  moonriseEl.textContent = moonrise
    ? viewingDate(moonrise)
    : 'Unavailable';

  if (suggestedTime) {
    visibleEl.textContent = viewingDate(suggestedTime);

    noteEl.textContent =
      `Suggested swim evening: ${formatDate(viewingDay)}, ` +
      `based on moon being at least ${MIN_MOON_ALTITUDE}° high ` +
      `and after sunset.`;
  } else {
    visibleEl.textContent = 'Unavailable';

    noteEl.textContent =
      'Could not find a suitable evening viewing time.';
  }



  console.info('[SunMoon]', {
    sunrise: formatTime(sunrise),
    sunset: formatTime(sunset),
    fullMoon: fullMoon.toISOString(),
    viewingDay: formatDate(viewingDay),
    moonrise: moonrise?.toISOString(),
    altitude15: altitude15?.toISOString(),
    civilDusk: dusk?.toISOString(),
    suggestedTime: suggestedTime?.toISOString()
  });
}


/* ========= Collapsible forecast & initial loads ========= */
window.addEventListener('DOMContentLoaded', () => {
  // collapse forecast by default
  const card = document.getElementById('forecastCard');
  const toggle = document.getElementById('wx-toggle');
  if (card && toggle) {
    card.classList.add('collapsed');
    toggle.addEventListener('click', () => {
      const isCollapsed = card.classList.toggle('collapsed');
      toggle.setAttribute('aria-expanded', String(!isCollapsed));
      toggle.textContent = isCollapsed ? 'Show forecast ▾' : 'Hide forecast ▴';
    });
  }

  // Boards collapse toggle
  const boardsCard = document.querySelector('.boards-card');
  const boardsTog  = document.getElementById('boards-toggle');
  if (boardsCard && boardsTog) {
    boardsCard.classList.add('collapsed');
    boardsTog.addEventListener('click', () => {
      const isCollapsed = boardsCard.classList.toggle('collapsed');
      boardsTog.setAttribute('aria-expanded', String(!isCollapsed));
      boardsTog.textContent = isCollapsed ? 'Show boards ▾' : 'Hide boards ▴';
    });
  }

  // defaults that match the 'active' buttons
  loadTemps(10);
  loadFlow(14);
  loadEDM();
  loadWeather();
  loadBoards("Shiplake Lock to Marsh Lock");
  loadSunMoon();


  // range button handlers
  document.getElementById('tempRanges')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-days]'); if (!btn) return;
    loadTemps(parseInt(btn.dataset.days, 10));
  });
  document.getElementById('flowRanges')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-days]'); if (!btn) return;
    loadFlow(parseInt(btn.dataset.days, 10));
  });
});



/* ========= Seasonal effects (Christmas + Snow + 💩 + 🥞 + 🥓) =========
   Christmas theme: ON 1 Dec - 1 Jan (inclusive).
   Snow: shown Dec-Feb; ON by default in December and on New Year's Day.
   1 January: about 30% bacon, 70% snow, for Ian Bacon's birthday.
   Pancake Day 2026: pancakes; sewage active: poo (except on special days).
   The snow button never displays an emoji.
================================================================== */
(function seasonalEffects() {
  const TZ = "Europe/London";
  const root = document.documentElement;

  // Change to 0.50 if you want half bacon / half snow.
  const BACON_PROPORTION = 0.30;

  // --- UK date helpers ---

  function ukParts(dUtc = new Date()) {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: TZ,
      year: "numeric",
      month: "numeric",
      day: "numeric"
    }).formatToParts(dUtc);

    const values = {};

    for (const p of parts) {
      if (p.type !== "literal") {
        values[p.type] = Number(p.value);
      }
    }

    return {
      y: values.year,
      m: values.month,
      d: values.day
    };
  }

  const dateKey = () => {
    const { y, m, d } = ukParts();
    return `${y}-${m}-${d}`;
  };

  function inChristmasWindow() {
    const { m, d } = ukParts();
    return m === 12 || (m === 1 && d === 1);
  }

  function inSnowSeason() {
    const { m } = ukParts();
    return m === 12 || m === 1 || m === 2;
  }

  function inJanFeb() {
    const { m } = ukParts();
    return m === 1 || m === 2;
  }

  function isNewYearsDay() {
    const { m, d } = ukParts();
    return m === 1 && d === 1;
  }

  function isPancakeDayUK() {
    const { y, m, d } = ukParts();
    return y === 2026 && m === 2 && d === 17;
  }

  // --- Animation modes ---

  let previewMode = null;
  let pooMode = false;

  try {
    pooMode = sessionStorage.getItem("pooMode") === "1";
  } catch {}

  function savePoo(value) {
    pooMode = Boolean(value);

    try {
      sessionStorage.setItem(
        "pooMode",
        pooMode ? "1" : "0"
      );
    } catch {}
  }

  function getFlakeMode() {
    // Optional manual preview takes priority.
    if (previewMode) return previewMode;

    // Preserve the original emoji testing helper.
    if (window._flakeEmoji) return "override";

    // Special dates override sewage status.
    if (isPancakeDayUK()) return "pancake";
    if (isNewYearsDay()) return "bacon-mix";

    if (pooMode || window._sewageActive) return "poo";

    return "snow";
  }

  // Each individual flake receives its own symbol.
  // null means a normal white snow dot.
  function pickFlakeToken(mode) {
    switch (mode) {
      case "override":
        return window._flakeEmoji;

      case "pancake":
        return "🥞";

      case "poo":
        return "💩";

      case "bacon":
        return "🥓";

      case "bacon-mix":
        return Math.random() < BACON_PROPORTION
          ? "🥓"
          : null;

      default:
        return null;
    }
  }

  // --- Elements ---

  let btn = document.getElementById("snow-toggle");
  let cnv = document.getElementById("snow-canvas");

  if (!btn) {
    btn = document.createElement("button");
    btn.id = "snow-toggle";
    btn.className = "btn btn-small xmas-toggle";
    btn.title = "Toggle snow";
    btn.textContent = "Snow";

    document.body.appendChild(btn);
  }

  if (!cnv) {
    cnv = document.createElement("canvas");
    cnv.id = "snow-canvas";
    cnv.setAttribute("aria-hidden", "true");

    document.body.appendChild(cnv);
  }

  // --- Animation state ---

  let rafId = null;
  let resizeHandler = null;
  let flakes = [];
  let DPR = 1;

  function buildFlakes(w, h, mode) {
    const count =
      Math.floor(
        (window.innerWidth * window.innerHeight) / 18000
      ) + 60;

    return Array.from({ length: count }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      r: 0.7 + Math.random() * 2.2,
      s: 0.4 + Math.random() * 0.9,
      a: Math.random() * Math.PI * 2,
      drift: 0.3 + Math.random() * 0.7,
      o: 0.5 + Math.random() * 0.5,
      token: pickFlakeToken(mode)
    }));
  }

  function startSnow(canvas) {
    if (
      window.matchMedia(
        "(prefers-reduced-motion: reduce)"
      ).matches
    ) {
      return;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const mode = getFlakeMode();

    DPR = Math.min(window.devicePixelRatio || 1, 2);

    function resize() {
      canvas.width =
        Math.floor(window.innerWidth * DPR);

      canvas.height =
        Math.floor(window.innerHeight * DPR);

      flakes = buildFlakes(
        canvas.width,
        canvas.height,
        mode
      );
    }

    resize();

    resizeHandler = resize;
    window.addEventListener("resize", resizeHandler);

    console.info("[snow] choice", {
      mode,
      baconShare:
        mode === "bacon-mix" ? BACON_PROPORTION : 0,
      sewageActive: !!window._sewageActive,
      ukNow: new Date().toLocaleString("en-GB", {
        timeZone: TZ
      })
    });

    // --- Main animation loop ---

    function tick() {
      ctx.clearRect(
        0,
        0,
        canvas.width,
        canvas.height
      );

      ctx.globalCompositeOperation = "source-over";
      ctx.textBaseline = "middle";

      for (const f of flakes) {
        // Falling motion
        f.y += f.s * DPR;

        // Gentle horizontal movement
        f.x += Math.cos(f.a += 0.01)
          * f.drift * DPR;

        const margin = 24 * DPR;

        // Wrap around edges
        if (f.y > canvas.height + margin) {
          f.y = -margin;
          f.x = Math.random() * canvas.width;
        }

        if (f.x < -margin) {
          f.x = canvas.width + margin;
        } else if (f.x > canvas.width + margin) {
          f.x = -margin;
        }

        if (f.token) {
          // Draw emoji
          ctx.globalAlpha = Math.min(
            1,
            0.6 + f.o * 0.4
          );

          const px =
            Math.max(10, Math.min(22, f.r * 8)) * DPR;

          ctx.font =
            `${px}px system-ui, ` +
            `Apple Color Emoji, ` +
            `Segoe UI Emoji, ` +
            `Noto Color Emoji`;

          ctx.fillText(f.token, f.x, f.y);

        } else {
          // Draw ordinary snow
          ctx.globalAlpha = f.o;
          ctx.fillStyle = "#fff";

          ctx.beginPath();
          ctx.arc(
            f.x,
            f.y,
            f.r * DPR,
            0,
            Math.PI * 2
          );
          ctx.fill();
        }
      }

      ctx.globalAlpha = 1;

      rafId = requestAnimationFrame(tick);
    }

    tick();
  }

  function stopSnow(canvas) {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }

    if (resizeHandler) {
      window.removeEventListener(
        "resize",
        resizeHandler
      );
      resizeHandler = null;
    }

    const ctx = canvas.getContext("2d");

    if (ctx) {
      ctx.clearRect(
        0,
        0,
        canvas.width,
        canvas.height
      );
    }
  }

  // --- Christmas theme ---

  function enableChristmasTheme(on) {
    root.classList.toggle(
      "christmas",
      Boolean(on)
    );

    if (on) {
      ensureSantaHat();
    }
  }

  // --- Snow controls ---

  function setSnow(on) {
    // Stop any existing animation before starting.
    stopSnow(cnv);

    btn.dataset.on = on ? "1" : "";

    // Deliberately never show emojis on the button.
    btn.textContent = on
      ? "Snow: on"
      : "Snow: off";

    if (on) {
      startSnow(cnv);
    }
  }

  function snowPrefKey() {
    const { y } = ukParts();
    return `snowPref-${y}`;
  }

  function initialSnowSetting() {
    // December and New Year's Day: on by default.
    if (inChristmasWindow()) {
      return true;
    }

    // January/February: remember user's preference.
    if (inJanFeb()) {
      let stored = null;

      try {
        stored = localStorage.getItem(
          snowPrefKey()
        );
      } catch {}

      return stored === "on";
    }

    return false;
  }

  // --- Initial setup ---

  btn.hidden = !inSnowSeason();

  enableChristmasTheme(inChristmasWindow());

  setSnow(initialSnowSetting());

  // --- Snow button ---

  const CLICK_WINDOW_MS = 7000;
  const clicks = [];

  btn.addEventListener("click", () => {
    const next = btn.dataset.on !== "1";

    setSnow(next);

    if (inJanFeb() && !inChristmasWindow()) {
      try {
        localStorage.setItem(
          snowPrefKey(),
          next ? "on" : "off"
        );
      } catch {}
    } else {
      try {
        localStorage.removeItem(snowPrefKey());
      } catch {}
    }

    // Triple-click easter egg: toggle poo mode.
    const clickTime = Date.now();

    clicks.push(clickTime);

    while (
      clicks.length &&
      clickTime - clicks[0] > CLICK_WINDOW_MS
    ) {
      clicks.shift();
    }

    if (clicks.length >= 3) {
      savePoo(!pooMode);
      clicks.length = 0;

      if (btn.dataset.on === "1") {
        setSnow(true);
      }
    }
  });

  // --- React to sewage status changes ---

  window.addEventListener("edm-change", () => {
    if (btn.dataset.on === "1") {
      setSnow(true);
    }
  });

  // --- Automatic day rollover ---

  // Check each minute whether the UK calendar date
  // has changed. This allows bacon to appear after
  // midnight on New Year's Day and disappear on 2 Jan.

  let lastDate = dateKey();

  window.setInterval(() => {
    const currentDate = dateKey();

    if (currentDate === lastDate) return;

    lastDate = currentDate;

    btn.hidden = !inSnowSeason();

    enableChristmasTheme(
      inChristmasWindow()
    );

    setSnow(initialSnowSetting());

  }, 60 * 1000);

  // --- Debug and preview helpers ---

  Object.assign(window, {

    // Force a single emoji everywhere.
    // Example: _forceEmoji("🥓")
    _forceEmoji(emoji) {
      window._flakeEmoji = emoji;
      previewMode = null;

      if (btn.dataset.on === "1") {
        setSnow(true);
      }
    },

    // Preview bacon + snow without changing date.
    _previewBacon() {
      previewMode = "bacon-mix";
      setSnow(true);
    },

    // Restore automatic date-based effects.
    _resetSnowPreview() {
      previewMode = null;
      window._flakeEmoji = null;

      setSnow(initialSnowSetting());
    },

    _ukNow() {
      return new Date().toLocaleString(
        "en-GB",
        { timeZone: TZ }
      );
    },

    _restartSnow() {
      if (btn.dataset.on === "1") {
        setSnow(true);
      }
    }
  });

})();
