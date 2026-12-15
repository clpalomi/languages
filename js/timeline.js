export function aggregate(rows, interval) {
  const sums = new Map();
  for (const row of rows) {
    const date = new Date(row.date);
    if (!Number.isFinite(+date)) continue;
    if (interval === 'month') date.setUTCDate(1);
    if (interval === 'week') date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    sums.set(+date, (sums.get(+date) || 0) + Number(row.minutes));
  }
  if (!sums.size) return [];
  const dates = [...sums.keys()].sort((a,b) => a-b);
  const points = [];
  let total = 0;
  const divisor = interval === 'day' ? 1 : 60;
  const cursor = new Date(dates[0]);
  while (+cursor <= dates.at(-1)) {
    const minutes = sums.get(+cursor) || 0;
    total += minutes;
    points.push({ date: cursor.toISOString().slice(0, interval === 'month' ? 7 : 10),
      period: minutes / divisor, total: total / divisor });
    if (interval === 'month') cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    else cursor.setUTCDate(cursor.getUTCDate() + (interval === 'week' ? 7 : 1));
  }
  return points;
}

const format = new Intl.NumberFormat('en', { maximumFractionDigits: 2 }).format;

function draw(chart, points, mode, unit) {
  const width = Math.max(chart.clientWidth, 260);
  const step = (width - 72) / points.length;
  const max = points.reduce((high, p) => Math.max(high, p[mode]), 0) || 1;
  const x = i => 60 + (i + .5) * step;
  const y = p => 218 - 186 * p[mode] / max;
  const grid = Array.from({length:5}, (_, i) => {
    const top = 218 - i * 46.5;
    return `<path d="M56 ${top}H${width-8}" stroke="var(--border)"/>
      <text x="50" y="${top+4}" text-anchor="end">${format(i*max/4)}</text>`;
  }).join('');
  const line = mode === 'total' ? `<polyline fill="none" stroke="var(--primary-600)" stroke-width="3"
    points="${points.map((p,i) => x(i)+','+y(p)).join(' ')}"/>` : '';
  const bar = Math.min(42, step * .72);
  const marks = points.map((p,i) => {
    const mark = mode === 'total'
      ? `<circle cx="${x(i)}" cy="${y(p)}" r="${Math.min(4,step/3)}"/>`
      : `<rect x="${x(i)-bar/2}" y="${y(p)}" width="${bar}" height="${218-y(p)}" rx="${Math.min(5,bar/4)}"/>`;
    return `<g fill="var(--primary-600)"><title>${p.date} · ${format(p[mode])} ${unit}</title>${mark}
      <rect x="${x(i)-step/2}" y="20" width="${step}" height="198" fill="transparent"/></g>`;
  }).join('');
  const labels = [];
  const count = Math.min(points.length, Math.floor((width - 72) / 110));
  for (let i = 1; i < count - 1; i++) {
    const index = Math.round(i * (points.length - 1) / (count - 1));
    labels.push(`<text x="${x(index)}" y="244" text-anchor="middle">${points[index].date}</text>`);
  }
  chart.innerHTML = `<svg width="${width}" height="266" fill="currentColor" aria-hidden="true">
    ${grid}${labels.join('')}${line}${marks}<text x="56" y="244">${points[0].date}</text>
    ${points.length > 1 ? `<text x="${width-8}" text-anchor="end" y="244">${points.at(-1).date}</text>` : ''}
    </svg>`;
}

function openTimeline(language, rows) {
  const dialog = document.querySelector('#timeline');
  const chart = dialog.querySelector('#timeline-chart');
  dialog.querySelector('h2').textContent = language;
  dialog.querySelector('details').open = false;
  let interval = 'week';
  let mode = 'period';
  function render() {
    dialog.querySelectorAll('.timeline-options button').forEach(button => {
      const active = [interval, mode].includes(button.value);
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    const points = aggregate(rows, interval);
    const unit = interval === 'day' ? 'min' : 'h';
    const label = interval === 'day' ? 'Minutes' : 'Hours';
    dialog.querySelector('#timeline-caption').textContent =
      (mode === 'total' ? `Cumulative ${label.toLowerCase()} by ${interval}` : `${label} per ${interval}`) +
      (interval === 'week' ? ' · Weeks start Monday' : '');
    if (!points.length) {
      chart.textContent = 'No dated entries available.';
      dialog.querySelector('table').replaceChildren();
      return;
    }
    draw(chart, points, mode, unit);
    dialog.querySelector('table').innerHTML = `<thead><tr><th>Period start</th><th>Time (${unit})</th><th>Cumulative (${unit})</th></tr></thead>
      <tbody>${points.map(p => `<tr><td>${p.date}</td><td>${format(p.period)}</td><td>${format(p.total)}</td></tr>`).join('')}</tbody>`;
  }
  dialog.querySelector('.timeline-options').onclick = event => {
    const value = event.target.value;
    if (!value) return;
    if (['period','total'].includes(value)) mode = value;
    else interval = value;
    render();
  };
  dialog.showModal();
  render();
  window.addEventListener('resize', render);
  dialog.onclose = () => window.removeEventListener('resize', render);
}

export function renderRanking(rows, error) {
  const list = document.querySelector('#ranking');
  const totals = new Map();
  for (const {language, minutes} of rows) {
    if (language && minutes > 0) totals.set(language, (totals.get(language) || 0) + Number(minutes));
  }
  list.replaceChildren();
  if (error || !totals.size) {
    const item = document.createElement('li');
    item.textContent = error ? 'Could not load study history.' : 'Log study time to see your ranking.';
    list.append(item);
    return;
  }
  const top = [...totals].sort(([a,x],[b,y]) => y-x || a.localeCompare(b)).slice(0,5);
  top.forEach(([language, minutes], index) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.className = 'side-btn';
    button.title = `View ${language} study timeline`;
    button.setAttribute('aria-haspopup', 'dialog');
    const duration = [minutes >= 60 && Math.floor(minutes/60)+'h', minutes%60 && minutes%60+'m'].filter(Boolean).join(' ');
    button.innerHTML = `<b>${index+1}</b><span></span><small>${duration}</small>`;
    button.querySelector('span').textContent = language;
    button.onclick = () => openTimeline(language, rows.filter(row => row.language === language));
    item.append(button);
    list.append(item);
  });
}
