// 真实气象接入：Open-Meteo（ECMWF/GFS，CC-BY 4.0）+ 基于真实预报的病害侵染风险与施药窗口计算
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';

const DISCLAIMER = '数据来自 Open-Meteo（ECMWF/GFS 全球数值模式，CC-BY 4.0 开放授权），每 10 分钟自动刷新、可手动刷新。它与您手机上的「中国气象局 / 和风 / 彩云」等 App 是两个不同数据源，且本页按城市级格点（市中心坐标）给出未来多日趋势，手机多为 GPS 实时观测，定位精度与量级不同，故个别数值会有差异。本页侧重「未来几天是否利于病害发生」的趋势判断，实时实况以手机天气为准。';

const WMO = {
  0: ['晴', '☀️'], 1: ['晴间多云', '🌤️'], 2: ['多云', '⛅'], 3: ['阴', '☁️'],
  45: ['雾', '🌫️'], 48: ['雾凇', '🌫️'],
  51: ['小毛毛雨', '🌦️'], 53: ['毛毛雨', '🌦️'], 55: ['大毛毛雨', '🌧️'],
  56: ['冻毛毛雨', '🌧️'], 57: ['强冻毛毛雨', '🌧️'],
  61: ['小雨', '🌧️'], 63: ['中雨', '🌧️'], 65: ['大雨', '🌧️'],
  66: ['冻雨', '🌧️'], 67: ['强冻雨', '🌧️'],
  71: ['小雪', '🌨️'], 73: ['中雪', '🌨️'], 75: ['大雪', '🌨️'], 77: ['米雪', '🌨️'],
  80: ['小阵雨', '🌦️'], 81: ['阵雨', '🌦️'], 82: ['强阵雨', '⛈️'],
  85: ['小阵雪', '🌨️'], 86: ['大阵雪', '🌨️'],
  95: ['雷阵雨', '⛈️'], 96: ['雷阵雨伴冰雹', '⛈️'], 99: ['强雷阵雨伴冰雹', '⛈️'],
};
function wmo(code) { return WMO[Number(code)] || ['多云', '⛅']; }
function windScale(kmh) {
  const v = Number(kmh) || 0;
  const t = [1, 6, 12, 20, 29, 39, 50, 62, 75, 89, 103, 118];
  let s = 0; for (const x of t) if (v >= x) s++;
  return Math.min(12, s);
}

function cachePath(lat, lng) { const dir = process.env.WEATHER_CACHE_DIR || ''; return dir ? path.join(dir, `${lat.toFixed(3)}_${lng.toFixed(3)}.json`) : ''; }

export async function fetchForecast(lat, lng, { force = false, days = 16 } = {}) {
  const cp = cachePath(Number(lat), Number(lng));
  if (cp && !force && fs.existsSync(cp)) {
    try {
      const c = JSON.parse(fs.readFileSync(cp, 'utf8'));
      if (Date.now() - c._fetched_ts < 10 * 60 * 1000) return { ...c, cache_hit: true };
    } catch {}
  }
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', String(lat));
  url.searchParams.set('longitude', String(lng));
  url.searchParams.set('timezone', 'Asia/Shanghai');
  url.searchParams.set('forecast_days', String(Math.min(16, days)));
  url.searchParams.set('current', 'temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,wind_direction_10m,apparent_temperature');
  url.searchParams.set('hourly', 'temperature_2m,relative_humidity_2m,precipitation,precipitation_probability,wind_speed_10m,weather_code');
  url.searchParams.set('daily', 'weather_code,temperature_2m_max,temperature_2m_min,temperature_2m_mean,precipitation_sum,precipitation_probability_max,wind_speed_10m_max');
  const raw = await httpsGetJson(url);
  const out = { _fetched_ts: Date.now(), _fetched_at: new Date().toISOString(), raw, cache_hit: false };
  if (cp) { try { fs.mkdirSync(path.dirname(cp), { recursive: true }); fs.writeFileSync(cp, JSON.stringify(out)); } catch {} }
  return out;
}


function httpsGetJson(urlObj, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const u = new URL(String(urlObj));
    const opts = { hostname: u.hostname, path: u.pathname + u.search, method: 'GET', headers: { 'User-Agent': 'maizhizhen-local/2.2' } };
    // 使用系统根证书（macOS /etc/ssl/cert.pem），兼容 Let's Encrypt 新中间证书链
    for (const caPath of ['/etc/ssl/cert.pem', '/etc/pki/tls/certs/ca-bundle.crt']) {
      if (fs.existsSync(caPath)) { try { opts.ca = fs.readFileSync(caPath); break; } catch {} }
    }
    const req = https.request(opts, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', c => { data += c; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`open-meteo HTTP ${res.statusCode}`));
        try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('open-meteo invalid json')); }
      });
    });
    req.setTimeout(timeoutMs, () => { req.destroy(new Error('open-meteo timeout')); });
    req.on('error', reject);
    req.end();
  });
}

export function normalizeForecast(raw) {
  const d = raw.daily || {};
  const h = raw.hourly || {};
  const hourlyHum = h.relative_humidity_2m || [];
  const hourlyWind = h.wind_speed_10m || [];
  const hourlyTime = h.time || [];
  const days = (d.time || []).map((date, i) => {
    // 从逐小时数据聚合当天湿度均值与风速峰值
    let hs = 0, hn = 0, ws = 0;
    for (let k = 0; k < hourlyTime.length; k++) {
      if (String(hourlyTime[k]).slice(0, 10) !== date) continue;
      if (hourlyHum[k] != null) { hs += Number(hourlyHum[k]); hn++; }
      if (hourlyWind[k] != null) ws = Math.max(ws, Number(hourlyWind[k]));
    }
    const humidity = hn ? Math.round(hs / hn) : 0;
    const windSpeed = Math.max(ws, Number(d.wind_speed_10m_max?.[i] || 0));
    const [text, icon] = wmo(d.weather_code?.[i]);
    const tmax = d.temperature_2m_max?.[i], tmin = d.temperature_2m_min?.[i], tmean = d.temperature_2m_mean?.[i];
    return {
      date,
      temp_avg: tmean != null ? Number(tmean) : Number(((Number(tmax) + Number(tmin)) / 2).toFixed(1)),
      temp_max: tmax != null ? Math.round(Number(tmax)) : null,
      temp_min: tmin != null ? Math.round(Number(tmin)) : null,
      humidity, precip: Number(d.precipitation_sum?.[i] || 0),
      precip_probability: d.precipitation_probability_max?.[i] ?? null,
      wind_scale: windScale(windSpeed), wind_speed: Math.round(windSpeed),
      text_day: text, icon, uv: null, real: true,
    };
  });
  const c = raw.current || {};
  const [ctext, cicon] = wmo(c.weather_code);
  const current = {
    time: c.time, temperature: c.temperature_2m, temperature_2m: c.temperature_2m, apparent_temperature: c.apparent_temperature,
    humidity: c.relative_humidity_2m, relative_humidity_2m: c.relative_humidity_2m,
    precip: c.precipitation, precipitation: c.precipitation, weather_code: c.weather_code, text: ctext, icon: cicon,
    wind_speed: c.wind_speed_10m, wind_scale: windScale(c.wind_speed_10m), wind_direction: c.wind_direction_10m,
    temp: c.temperature_2m, wind: c.wind_speed_10m, updated_at: String(c.time || '').replace('T', ' '),
  };
  return { daily: days, current, updated_at: new Date().toISOString().slice(0, 19).replace('T', ' ') };
}

export function evalDailyRisk(days, rule) {
  const r = rule || {};
  const hasRule = r.temp_min != null || r.temp_max != null || r.humidity_min != null;
  const out = days.map(d => {
    const temp_ok = r.temp_min != null && r.temp_max != null ? (d.temp_avg >= r.temp_min && d.temp_avg <= r.temp_max) : true;
    const humidity_ok = r.humidity_min != null ? d.humidity >= r.humidity_min : false;
    const is_warm_humid_day = temp_ok && humidity_ok;
    const is_favorable_day = is_warm_humid_day && (d.precip > 0 || d.humidity >= (r.humidity_min || 85));
    // 真实风险分：0=低 1=偏低 2=中 3=高 4=极高
    const cloudyRain = d.precip > 0.1;
    let risk_score = 0;
    if (temp_ok) risk_score += 1;
    if (humidity_ok) risk_score += 2;
    if (is_warm_humid_day && cloudyRain) risk_score += 1;
    if (!temp_ok && r.temp_min != null && d.temp_avg < r.temp_min) risk_score = Math.max(0, risk_score);
    const risk_level = risk_score >= 3 ? '高' : risk_score >= 2 ? '中' : '低';
    const spray_ok = d.wind_scale <= 3 && d.precip < 2 && d.wind_speed < 25;
    let spray_tip = '气象条件适宜作业';
    if (!spray_ok) {
      if (d.precip >= 2) spray_tip = '有降水，不宜喷施';
      else if (d.wind_scale > 3) spray_tip = '风力偏大，不宜喷施（易漂移）';
      else spray_tip = '风速偏大，避免中午高温时段作业';
    }
    const spray_advice = spray_ok
      ? '可按计划作业，避开中午高温时段；喷后 4 小时内遇雨需补喷。'
      : '建议推迟到无雨、微风时段作业。';
    return { ...d, is_warm_humid_day, is_favorable_day, temp_ok, humidity_ok, risk_score, risk_level, spray_ok, spray_tip, spray_advice, real: true };
  });
  return out;
}

function longestRun(arr, pred) {
  let best = { len: 0, start: -1, end: -1 }, cur = { len: 0, start: -1 };
  arr.forEach((x, i) => {
    if (pred(x)) { if (cur.len === 0) cur.start = i; cur.len++; if (cur.len > best.len) best = { len: cur.len, start: cur.start, end: i }; }
    else cur = { len: 0, start: -1 };
  });
  return best;
}

function sprayWindows(dailyRisk) {
  const wins = [];
  let i = 0;
  while (i < dailyRisk.length) {
    if (dailyRisk[i].spray_ok) {
      let j = i;
      while (j + 1 < dailyRisk.length && dailyRisk[j + 1].spray_ok) j++;
      const seg = dailyRisk.slice(i, j + 1);
      const avg_temp = Number((seg.reduce((s, x) => s + x.temp_avg, 0) / seg.length).toFixed(1));
      const avg_humidity = Math.round(seg.reduce((s, x) => s + x.humidity, 0) / seg.length);
      const maxWind = Math.max(...seg.map(x => x.wind_scale));
      const grade = seg.length >= 3 && maxWind <= 2 ? '优' : seg.length >= 2 ? '良' : '一般';
      wins.push({ start: seg[0].date, end: seg[seg.length - 1].date, days: seg.length, grade, avg_temp, avg_humidity });
      i = j + 1;
    } else i++;
  }
  return wins;
}

export function buildRiskPayload({ disease, rule, forecast, city, cityName, stateDetections = [], sampleSize = 0 }) {
  const norm = normalizeForecast(forecast.raw);
  const dailyRisk = evalDailyRisk(norm.daily, rule);
  const run = longestRun(dailyRisk, x => x.is_warm_humid_day);
  const highDays = dailyRisk.filter(x => x.risk_level === '高' || x.risk_score >= 3).map(x => x.date);
  const windows = sprayWindows(dailyRisk);
  const overall = run.len >= 3 ? '高' : run.len >= 2 ? '中' : (highDays.length ? '中' : '低');
  const r = rule || {};
  const span = run.len ? `${dailyRisk[run.start].date} 至 ${dailyRisk[run.end].date}` : '无连续适宜日';
  const w0 = windows[0];
  let summary = `${dailyRisk.length} 天滚动预报中，满足${disease}适宜侵染条件（日均温 ${r.temp_min ?? '—'}-${r.temp_max ?? '—'}℃、相对湿度≥${r.humidity_min ?? '—'}%）的最长连续天数为 ${run.len} 天（${span}），整体风险等级「${overall}」。`;
  if (highDays.length) summary += `高风险日：${highDays.slice(0, 5).join('、')}。`;
  if (w0) summary += `建议在 ${w0.start} 至 ${w0.end}（${w0.grade}窗口，${w0.days} 天）完成保护性施药；${r.key_stage || '关键生育期'}务必抢在降水过程前完成用药。`;
  else summary += '未来预报期内暂无明显无雨微风窗口，请关注逐日变化并抓住降雨间隙作业。';
  return {
    disease, rule: r,
    calibration: {
      source: 'baseline', sample_size: sampleSize, min_sample_size: 30,
      threshold_source: { temp_min: 'baseline', temp_max: 'baseline', humidity_min: 'baseline', humidity_max: 'baseline' },
      measured: { available: sampleSize > 0, sample_size: sampleSize },
      note: sampleSize >= 30 ? `已累积 ${sampleSize} 条诊断记录，阈值仍沿用农艺基线以保证稳定。` : `实测样本不足（${sampleSize}/30 条），本次阈值沿用农艺基线；检测记录累积到门槛后自动改用实测校准值。`,
    },
    threshold_source: 'baseline', sample_size: sampleSize,
    daily_risk: dailyRisk, selected_dates: dailyRisk.map(x => x.date), selected_risk: dailyRisk,
    overall_risk: overall, max_consecutive_warm_humid_days: run.len,
    max_consecutive_span: { start: run.len ? dailyRisk[run.start].date : null, end: run.len ? dailyRisk[run.end].date : null, days: run.len },
    high_risk_days: highDays, spray_windows: windows, summary,
    model_available: true, supported: true,
    city, city_name: cityName, mode: 'real', real: true,
    source: 'Open-Meteo（ECMWF/GFS 全球数值模式，实时）', source_url: 'https://open-meteo.com/',
    generated_at: norm.daily[0]?.date || '', updated_at: norm.updated_at, current: norm.current,
    disclaimer: DISCLAIMER, available_dates: dailyRisk.map(x => x.date),
    _cache_hit: !!forecast.cache_hit,
  };
}

export function buildComparePayload({ forecast, lat, lng, cityName, rules, stateDetections = [], training = null }) {
  const norm = normalizeForecast(forecast.raw);
  const items = [];
  let focus = null;
  for (const r of rules || []) {
    const rule = r.rule || {};
    const modeled = r.modeled !== undefined ? !!r.modeled : (rule.temp_min != null || rule.temp_max != null || rule.humidity_min != null);
    const dailyRisk = evalDailyRisk(norm.daily.slice(0, 8), rule);
    const run = longestRun(dailyRisk, x => x.is_warm_humid_day);
    const wins = sprayWindows(dailyRisk);
    const highDays = dailyRisk.filter(x => x.risk_level === '高').map(x => x.date);
    const overall = run.len >= 3 ? '高' : run.len >= 2 ? '中' : '低';
    const dets = stateDetections.filter(d => d.disease_type && (d.disease_type === r.name || r.name.includes(d.disease_type) || d.disease_type.includes(r.name)));
    const recent = dets.filter(d => Date.now() - new Date(String(d.created_at).replace(' ', 'T')).getTime() < 30 * 86400000);
    const activeMonths = rule.active_months || [];
    const month = new Date().getMonth() + 1;
    const item = {
      disease: r.name, category: r.category || rule.category || '病害', key_stage: rule.key_stage || r.level || '',
      overall_risk: overall, max_consecutive: run.len,
      favorable_span: run.len ? { start: dailyRisk[run.start].date, end: dailyRisk[run.end].date, days: run.len } : null,
      high_risk_day_count: highDays.length, high_risk_days: highDays,
      spray_window: wins[0] ? { start: wins[0].start, end: wins[0].end, days: wins[0].days, grade: wins[0].grade, avg_temp: wins[0].avg_temp, avg_humidity: wins[0].avg_humidity } : null,
      in_season: activeMonths.length ? activeMonths.includes(month) : true,
      threshold_source: 'baseline', sample_size: dets.length, has_weather_model: !!modeled,
      signals: { total_detections: dets.length, avg_confidence: dets.length ? Number((dets.reduce((s, d) => s + (Number(d.confidence) || 0), 0) / dets.length).toFixed(3)) : 0, last_detected_at: dets[0]?.created_at || null, recent_30d: recent.length },
    };
    items.push(item);
    const score = (overall === '高' ? 3 : overall === '中' ? 2 : 1) * 100 + run.len * 10 + (item.in_season ? 40 : 0) + highDays.length + item.signals.recent_30d;
    if (!focus || score > focus.score) focus = { score, name: r.name };
  }
  return {
    city: `${Number(lat).toFixed(4)},${Number(lng).toFixed(4)}`, city_name: cityName, mode: 'real', real: true,
    source: 'Open-Meteo（ECMWF/GFS 全球数值模式，实时）', updated_at: norm.updated_at,
    current: norm.current, disclaimer: DISCLAIMER, items,
    focus: focus?.name || null, training,
    data_note: training?.note || '', disease_total: items.length,
    modeled_total: items.filter(x => x.has_weather_model).length,
    _cache_hit: !!forecast.cache_hit,
  };
}
