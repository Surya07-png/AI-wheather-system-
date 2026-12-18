export const IST_TZ = 'Asia/Kolkata';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]),
  );

export function fmtIst(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    timeZone: IST_TZ,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function fmtIstTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-IN', {
    timeZone: IST_TZ,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function todayIstYmd() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function levelColor(levelOrScore) {
  if (typeof levelOrScore === 'number') {
    return levelOrScore < 35
      ? '#2dd4bf'
      : levelOrScore < 60
        ? '#fbbf24'
        : levelOrScore < 80
          ? '#fb923c'
          : '#f87171';
  }
  return (
    {
      low: '#2dd4bf',
      moderate: '#fbbf24',
      high: '#fb923c',
      severe: '#f87171',
    }[String(levelOrScore).toLowerCase()] || '#2dd4bf'
  );
}

export function levelLabel(level) {
  const s = String(level || 'low').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function statusLabel(s) {
  return (
    {
      open: 'Open',
      in_progress: 'In progress',
      resolved: 'Resolved',
    }[s] || s
  );
}

export function typeLabel(t) {
  return (
    {
      overflowing_bin: 'Overflowing bin',
      illegal_dumping: 'Illegal dumping',
      blocked_drain: 'Blocked drain',
      waterlogging: 'Waterlogging',
      fallen_tree: 'Fallen tree',
    }[t] || String(t || '').replace(/_/g, ' ')
  );
}

export const statusTag = (s) => `<span class="tag ${esc(s)}">${esc(statusLabel(s))}</span>`;
export const riskTag = (l) => `<span class="tag ${esc(l)}">${esc(levelLabel(l))}</span>`;

export function svgGroupedBars(labels, series, h = 165) {
  if (!labels.length) return '<div class="empty">No chart data available.</div>';
  const w = Math.max(320, labels.length * 54);
  const maxVal = Math.max(1, ...series.flatMap((s) => s.v));
  let out = `<svg viewBox="0 0 ${w} ${h + 26}" width="100%" role="img" aria-label="Bar chart">`;
  labels.forEach((lbl, i) => {
    const slotW = w / labels.length;
    const x = i * slotW + 8;
    const bw = (slotW - 16) / series.length;
    series.forEach((s, j) => {
      const val = Number(s.v[i] || 0);
      const bh = (val / maxVal) * h;
      out += `<rect x="${x + j * bw}" y="${h - bh}" width="${Math.max(2, bw - 2)}" height="${bh}" rx="3" fill="${s.c}" />`;
      if (val > 0 || labels.length <= 10) {
        out += `<text x="${x + j * bw + bw / 2 - 1}" y="${Math.max(10, h - bh - 4)}" text-anchor="middle">${val}</text>`;
      }
    });
    out += `<text x="${x + (slotW - 16) / 2}" y="${h + 16}" text-anchor="middle">${esc(lbl)}</text>`;
  });
  return `${out}</svg>`;
}

let toastTimer = null;
export function toast(msg) {
  const el = $('#tt');
  if (!el) return;
  el.innerHTML = `<div class="toast" role="status">${esc(msg)}</div>`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.innerHTML = '';
  }, 3000);
}

export function loadingBox(msg = 'Loading data…') {
  return `<div class="loading-box"><span class="spin" aria-hidden="true"></span> <span style="margin-left:8px">${esc(msg)}</span></div>`;
}

export function emptyBox(msg = 'No records found.') {
  return `<div class="empty">${esc(msg)}</div>`;
}

export function errorBanner(msg, retryAttr = 'data-act="retry"') {
  return `<div class="err-banner" role="alert"><span>${esc(msg)}</span><button class="btn o s" ${retryAttr}>Retry</button></div>`;
}

export function pagerHtml(pagination, key) {
  if (!pagination || pagination.totalPages <= 1) {
    return pagination
      ? `<div class="pager"><span>${pagination.total} total record${pagination.total === 1 ? '' : 's'}</span></div>`
      : '';
  }
  const { page, totalPages, total } = pagination;
  return `<div class="pager">
    <span>Page ${page} of ${totalPages} (${total} total)</span>
    <div class="row" style="margin:0">
      <button class="btn o s" data-page="${page - 1}" data-pager="${esc(key)}" ${page <= 1 ? 'disabled' : ''}>Previous</button>
      <button class="btn o s" data-page="${page + 1}" data-pager="${esc(key)}" ${page >= totalPages ? 'disabled' : ''}>Next</button>
    </div>
  </div>`;
}

export function closeModal() {
  const root = $('#modal-root');
  if (root) root.innerHTML = '';
}

export function openModal(title, bodyHtml, onMount) {
  const root = $('#modal-root');
  if (!root) return;
  root.innerHTML = `
    <div class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div class="modal">
        <div class="row between" style="margin-bottom:12px">
          <h3 id="modal-title" style="margin:0">${esc(title)}</h3>
          <button class="btn o s" id="modal-close" aria-label="Close dialog">Close</button>
        </div>
        <div id="modal-body">${bodyHtml}</div>
      </div>
    </div>
  `;
  const backdrop = $('.modal-backdrop', root);
  $('#modal-close', root)?.addEventListener('click', closeModal);
  backdrop?.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal();
  });
  const onEsc = (e) => {
    if (e.key === 'Escape') {
      closeModal();
      document.removeEventListener('keydown', onEsc);
    }
  };
  document.addEventListener('keydown', onEsc);
  if (onMount) onMount($('#modal-body', root));
}
