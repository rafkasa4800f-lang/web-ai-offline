const state = {
  database: null,
  flatQuestions: [],
  flatBab: []
};

const OPTION_ORDER = ['A', 'B', 'C', 'D', 'E'];
const BANK_MATCH_THRESHOLD = 52;

const els = {
  mapelSelect: document.getElementById('mapelSelect'),
  searchMode: document.getElementById('searchMode'),
  input: document.getElementById('questionInput'),
  searchBtn: document.getElementById('searchBtn'),
  clearBtn: document.getElementById('clearBtn'),
  reloadBtn: document.getElementById('reloadBtn'),
  result: document.getElementById('result'),
  connectionStatus: document.getElementById('connectionStatus'),
  swStatus: document.getElementById('swStatus'),
  databaseStatus: document.getElementById('databaseStatus'),
  focusStatus: document.getElementById('focusStatus')
};

document.addEventListener('DOMContentLoaded', init);

async function init() {
  updateConnectionStatus();
  window.addEventListener('online', updateConnectionStatus);
  window.addEventListener('offline', updateConnectionStatus);

  await registerServiceWorker();
  await loadDatabase();

  els.searchBtn.addEventListener('click', handleSearch);
  els.clearBtn.addEventListener('click', () => {
    els.input.value = '';
    els.result.innerHTML = '';
    els.input.focus();
  });
  els.reloadBtn.addEventListener('click', loadDatabase);
  els.mapelSelect.addEventListener('change', updateFocusStatus);
}

function updateConnectionStatus() {
  els.connectionStatus.textContent = navigator.onLine ? 'Online' : 'Offline';
  els.connectionStatus.style.color = navigator.onLine ? '#00ff66' : '#ffd166';
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) {
    els.swStatus.textContent = 'Tidak didukung';
    els.swStatus.style.color = '#ff477e';
    return;
  }

  try {
    await navigator.serviceWorker.register('/sw.js', { type: 'module' });
    els.swStatus.textContent = 'Aktif';
    els.swStatus.style.color = '#00ff66';
  } catch (error) {
    console.warn(error);
    els.swStatus.textContent = 'Gagal';
    els.swStatus.style.color = '#ff477e';
  }
}

async function loadDatabase() {
  els.databaseStatus.textContent = 'Memuat...';
  els.searchBtn.disabled = true;

  try {
    const response = await fetch('/database.json', { cache: 'force-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const database = await response.json();
    state.database = database;
    buildFlatData(database);
    populateMapelSelect(database);

    const totalMapel = database?.mapel?.length || 0;
    const totalBab = state.flatBab.length;
    const totalSoal = state.flatQuestions.length;

    els.databaseStatus.textContent = `${totalMapel} mapel / ${totalBab} bab / ${totalSoal} soal`;
    els.databaseStatus.style.color = '#00ff66';
    els.searchBtn.disabled = false;
    updateFocusStatus();
  } catch (error) {
    console.warn('Database gagal dimuat:', error);
    state.database = { mapel: [] };
    state.flatQuestions = [];
    state.flatBab = [];

    els.databaseStatus.textContent = 'Gagal / kosong';
    els.databaseStatus.style.color = '#ffd166';
    els.searchBtn.disabled = false;
    renderMessage('Database belum siap. Jalankan npm run build setelah mengisi folder databbuku.', 'warning');
  }
}

function buildFlatData(database) {
  state.flatQuestions = [];
  state.flatBab = [];

  for (const mapel of database?.mapel || []) {
    for (const bab of mapel.daftar_bab || []) {
      state.flatBab.push({
        mapel: mapel.nama_mapel,
        bab: bab.nama_bab,
        konten: bab.isi_bab?.konten || '',
        sumber: bab.isi_bab?.sumber_file || null
      });

      for (const soal of bab.soal || []) {
        state.flatQuestions.push({
          mapel: mapel.nama_mapel,
          bab: bab.nama_bab,
          nomor: soal.nomor,
          pertanyaan: soal.pertanyaan || '',
          opsi: soal.opsi || {},
          jawaban: soal.jawaban || null,
          jawaban_teks: soal.jawaban_teks || null,
          status_kunci: soal.status_kunci || 'belum_ada_kunci',
          sumber_soal: bab.soal_file?.sumber_file || null,
          sumber_kunci: bab.kunci_file?.sumber_file || null
        });
      }
    }
  }
}

function populateMapelSelect(database) {
  const current = els.mapelSelect.value || 'auto';
  const names = (database?.mapel || []).map((item) => item.nama_mapel);

  els.mapelSelect.innerHTML = '<option value="auto">Auto Deteksi Pelajaran</option>';

  for (const name of names) {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name;
    els.mapelSelect.appendChild(option);
  }

  if (current === 'auto' || names.includes(current)) {
    els.mapelSelect.value = current;
  }
}

function updateFocusStatus() {
  const value = els.mapelSelect.value;
  els.focusStatus.textContent = value === 'auto' ? 'Auto' : value;
}

function handleSearch() {
  const raw = els.input.value.trim();
  const mode = els.searchMode.value;

  if (!raw) {
    renderMessage('Masukkan soal terlebih dahulu.', 'warning');
    return;
  }

  const parsed = parseInputSoal(raw);

  if (!parsed.pertanyaan || Object.keys(parsed.opsi).length < 2) {
    renderMessage('Format soal tidak terbaca. Pastikan ada pertanyaan dan opsi A, B, C, D, atau E.', 'danger');
    return;
  }

  if (mode !== 'bab-only') {
    const bankResult = searchBankSoal(parsed);

    if (bankResult && bankResult.score >= BANK_MATCH_THRESHOLD && bankResult.item.jawaban) {
      renderBankResult(parsed, bankResult);
      return;
    }

    if (mode === 'bank-only') {
      renderBankOnlyNotFound(parsed, bankResult);
      return;
    }
  }

  const babResult = searchIsiBab(parsed);
  renderBabResult(parsed, babResult);
}

function parseInputSoal(raw) {
  const prepared = String(raw)
    .replace(/\r/g, '\n')
    .replace(/[\u00AD\uFFFD]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .trim();

  const optionRegex = /(?:^|\n|\s)([A-Ea-e])\s*[\.\)\:\-]\s+/g;
  const optionMatches = [...prepared.matchAll(optionRegex)];

  if (optionMatches.length === 0) {
    return {
      konteks: '',
      pertanyaan: prepared,
      opsi: {}
    };
  }

  const firstOption = optionMatches[0];
  const beforeOptions = prepared.slice(0, firstOption.index).trim();
  const opsi = {};

  for (let i = 0; i < optionMatches.length; i += 1) {
    const current = optionMatches[i];
    const next = optionMatches[i + 1];
    const label = current[1].toUpperCase();
    const start = current.index + current[0].length;
    const end = next ? next.index : prepared.length;
    const value = prepared.slice(start, end).replace(/\s+/g, ' ').trim();

    if (OPTION_ORDER.includes(label) && value) {
      opsi[label] = value;
    }
  }

  const { konteks, pertanyaan } = splitContextQuestion(beforeOptions);

  return {
    konteks,
    pertanyaan,
    opsi
  };
}

function splitContextQuestion(text) {
  const lines = String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return { konteks: '', pertanyaan: '' };
  }

  if (lines.length === 1) {
    const sentences = splitSentences(lines[0]);
    if (sentences.length <= 1) {
      return { konteks: '', pertanyaan: lines[0] };
    }

    const questionIndex = findQuestionSentenceIndex(sentences);
    return {
      konteks: sentences.slice(0, questionIndex).join(' ').trim(),
      pertanyaan: sentences[questionIndex] || sentences[sentences.length - 1]
    };
  }

  let questionLineIndex = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].includes('?') || /^(soal|pertanyaan)\s*[:\-]/i.test(lines[i])) {
      questionLineIndex = i;
      break;
    }
  }

  if (questionLineIndex === -1) questionLineIndex = lines.length - 1;

  return {
    konteks: lines.slice(0, questionLineIndex).join('\n').trim(),
    pertanyaan: lines[questionLineIndex]
      .replace(/^(soal|pertanyaan)\s*[:\-]\s*/i, '')
      .trim()
  };
}

function findQuestionSentenceIndex(sentences) {
  for (let i = sentences.length - 1; i >= 0; i -= 1) {
    if (sentences[i].includes('?')) return i;
  }
  return sentences.length - 1;
}

function searchBankSoal(parsed) {
  const candidates = filterByMapel(state.flatQuestions);
  let best = null;

  for (const item of candidates) {
    const questionScore = similarityPercent(parsed.pertanyaan, item.pertanyaan);
    const optionScore = optionSimilarity(parsed.opsi, item.opsi);
    const totalScore = Math.round((questionScore * 0.78) + (optionScore * 0.22));

    if (!best || totalScore > best.score) {
      best = {
        item,
        score: totalScore,
        questionScore,
        optionScore
      };
    }
  }

  return best;
}

function searchIsiBab(parsed) {
  const candidates = filterByMapel(state.flatBab).filter((item) => normalize(item.konten).length > 0);

  if (candidates.length === 0) {
    return {
      found: false,
      message: 'Tidak ada isi_bab.pdf yang terbaca untuk mapel/bab ini.',
      bestBab: null,
      optionScores: []
    };
  }

  let bestBab = null;
  let bestBabScore = -1;

  for (const bab of candidates) {
    const query = `${parsed.konteks} ${parsed.pertanyaan} ${Object.values(parsed.opsi).join(' ')}`;
    const babScore = scoreTextAgainstSource(query, bab.konten);

    if (babScore > bestBabScore) {
      bestBabScore = babScore;
      bestBab = bab;
    }
  }

  const sourceText = parsed.konteks && normalize(parsed.konteks).length > 25
    ? `${parsed.konteks}\n\n${bestBab?.konten || ''}`
    : bestBab?.konten || '';

  const optionScores = OPTION_ORDER
    .filter((label) => parsed.opsi[label])
    .map((label) => {
      const detail = scoreOption(parsed.opsi[label], sourceText);
      return {
        label,
        text: parsed.opsi[label],
        score: detail.score,
        exact: detail.exact,
        matchedWords: detail.matchedWords
      };
    })
    .sort((a, b) => b.score - a.score);

  return {
    found: optionScores.length > 0,
    bestBab,
    bestOption: optionScores[0] || null,
    optionScores,
    reference: findSnippet(sourceText, optionScores[0]?.text || parsed.pertanyaan)
  };
}

function filterByMapel(items) {
  const selected = els.mapelSelect.value;
  if (selected === 'auto') return items;
  return items.filter((item) => item.mapel === selected);
}

function similarityPercent(a, b) {
  const tokensA = tokenize(a);
  const tokensB = tokenize(b);

  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersection = 0;

  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }

  const union = new Set([...setA, ...setB]).size;
  const jaccard = union === 0 ? 0 : intersection / union;
  const coverageA = intersection / setA.size;
  const coverageB = intersection / setB.size;
  const exactBonus = normalize(a) && normalize(a) === normalize(b) ? 18 : 0;
  const containsBonus = normalize(a).includes(normalize(b)) || normalize(b).includes(normalize(a)) ? 8 : 0;

  return Math.min(100, Math.round((jaccard * 50) + (coverageA * 25) + (coverageB * 25) + exactBonus + containsBonus));
}

function optionSimilarity(inputOptions, bankOptions) {
  const labels = OPTION_ORDER.filter((label) => inputOptions[label] && bankOptions[label]);

  if (labels.length === 0) return 0;

  const total = labels.reduce((sum, label) => {
    return sum + similarityPercent(inputOptions[label], bankOptions[label]);
  }, 0);

  return Math.round(total / labels.length);
}

function scoreTextAgainstSource(query, source) {
  const sourceNorm = ` ${normalize(source)} `;
  const tokens = tokenize(query);
  let score = 0;

  for (const token of tokens) {
    if (sourceNorm.includes(` ${token} `)) score += 2;
  }

  return score;
}

function scoreOption(optionText, sourceText) {
  const sourceNorm = ` ${normalize(sourceText)} `;
  const optionNorm = normalize(optionText);
  const words = tokenize(optionText);
  const matchedWords = [];
  let score = 0;
  let exact = false;

  if (optionNorm && sourceNorm.includes(` ${optionNorm} `)) {
    score += 30;
    exact = true;
  } else if (optionNorm && normalize(sourceText).includes(optionNorm)) {
    score += 20;
    exact = true;
  }

  for (const word of words) {
    if (sourceNorm.includes(` ${word} `)) {
      score += 2;
      matchedWords.push(word);
    }
  }

  return { score, exact, matchedWords };
}

function renderBankResult(parsed, result) {
  const item = result.item;
  const answerLabels = Array.isArray(item.jawaban) ? item.jawaban : [item.jawaban];
  const answerText = answerLabels
    .map((label) => `${label}. ${item.opsi[label] || ''}`.trim())
    .join('<br>');

  els.result.innerHTML = `
    <div class="result-card found">
      <h2>Soal Ditemukan di Bank Soal</h2>
      <span class="pill green">Jawaban dari kunci.txt</span>
      <span class="pill">Mapel: ${escapeHtml(item.mapel)}</span>
      <span class="pill">Bab: ${escapeHtml(item.bab)}</span>
      <span class="pill yellow">Kemiripan: ${result.score}%</span>

      <p class="muted">Pertanyaan input:</p>
      <p><b>${escapeHtml(parsed.pertanyaan)}</b></p>

      <p class="muted">Jawaban benar:</p>
      <div class="answer-big">${answerText}</div>

      <div class="meta-grid">
        <div class="meta"><small>Sumber</small><strong>soal.pdf + kunci.txt</strong></div>
        <div class="meta"><small>Nomor Soal</small><strong>${escapeHtml(item.nomor)}</strong></div>
        <div class="meta"><small>Skor Pertanyaan</small><strong>${result.questionScore}%</strong></div>
        <div class="meta"><small>Skor Opsi</small><strong>${result.optionScore}%</strong></div>
      </div>

      <p class="muted">Sumber soal: ${escapeHtml(item.sumber_soal || '-')}</p>
      <p class="muted">Sumber kunci: ${escapeHtml(item.sumber_kunci || '-')}</p>
    </div>
  `;

  scrollToResult();
}

function renderBankOnlyNotFound(parsed, bankResult) {
  const extra = bankResult
    ? `<p class="muted">Kandidat terdekat: ${escapeHtml(bankResult.item.mapel)} / ${escapeHtml(bankResult.item.bab)} / Nomor ${escapeHtml(bankResult.item.nomor)} dengan kemiripan ${bankResult.score}%.</p>`
    : '';

  els.result.innerHTML = `
    <div class="result-card not-found">
      <h2>Soal Tidak Ditemukan di Bank Soal</h2>
      <span class="pill yellow">Mode hanya soal + kunci</span>
      <p class="muted">Pertanyaan:</p>
      <p><b>${escapeHtml(parsed.pertanyaan)}</b></p>
      ${extra}
    </div>
  `;

  scrollToResult();
}

function renderBabResult(parsed, result) {
  if (!result.found || !result.bestOption) {
    renderMessage(result.message || 'Jawaban tidak ditemukan.', 'warning');
    return;
  }

  const best = result.bestOption;
  const rows = result.optionScores.map((item) => `
    <tr>
      <td><span class="pill">${escapeHtml(item.label)}</span></td>
      <td>${escapeHtml(item.text)}</td>
      <td><strong>${escapeHtml(item.score)}</strong></td>
      <td>
        ${item.exact ? 'Frasa cocok' : 'Frasa tidak persis'}<br>
        <span class="muted">Kata cocok: ${escapeHtml(item.matchedWords.join(', ') || '-')}</span>
      </td>
    </tr>
  `).join('');

  els.result.innerHTML = `
    <div class="result-card not-found">
      <h2>Soal Tidak Ada di Bank Soal, Dicari dari Isi Bab</h2>
      <span class="pill yellow">Jawaban prediksi dari materi</span>
      <span class="pill">Mapel: ${escapeHtml(result.bestBab.mapel)}</span>
      <span class="pill">Bab: ${escapeHtml(result.bestBab.bab)}</span>

      <p class="muted">Pertanyaan:</p>
      <p><b>${escapeHtml(parsed.pertanyaan)}</b></p>

      <p class="muted">Prediksi jawaban terbaik:</p>
      <div class="answer-big">${escapeHtml(best.label)}. ${escapeHtml(best.text)}</div>

      <div class="meta-grid">
        <div class="meta"><small>Sumber</small><strong>isi_bab.pdf</strong></div>
        <div class="meta"><small>Skor Jawaban</small><strong>${escapeHtml(best.score)}</strong></div>
        <div class="meta"><small>Status</small><strong>Prediksi</strong></div>
        <div class="meta"><small>File</small><strong>${escapeHtml(result.bestBab.sumber || '-')}</strong></div>
      </div>
    </div>

    <div class="result-card">
      <h3>Referensi Teks Terdekat</h3>
      <p class="muted">${escapeHtml(result.reference || 'Tidak ada cuplikan referensi.')}</p>
    </div>

    <div class="result-card">
      <h3>Detail Skor Opsi</h3>
      <table class="compare-table">
        <thead>
          <tr>
            <th>Opsi</th>
            <th>Jawaban</th>
            <th>Skor</th>
            <th>Detail</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;

  scrollToResult();
}

function renderMessage(message, type = '') {
  const className = type === 'danger' ? 'error-card' : 'not-found';
  const pillClass = type === 'danger' ? 'red' : 'yellow';

  els.result.innerHTML = `
    <div class="result-card ${className}">
      <span class="pill ${pillClass}">${escapeHtml(type || 'info')}</span>
      <p>${escapeHtml(message)}</p>
    </div>
  `;

  scrollToResult();
}

function splitSentences(text) {
  const matches = String(text || '').match(/[^.!?]+[.!?]+|[^.!?]+$/g);
  return (matches || [])
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function findSnippet(sourceText, keywordText) {
  const sentences = splitSentences(sourceText);
  if (sentences.length === 0) return '';

  let bestSentence = sentences[0];
  let bestScore = -1;

  for (const sentence of sentences) {
    const score = scoreTextAgainstSource(keywordText, sentence);
    if (score > bestScore) {
      bestScore = score;
      bestSentence = sentence;
    }
  }

  return trimText(bestSentence, 420);
}

function trimText(text, limit = 300) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length <= limit ? clean : `${clean.slice(0, limit).trim()}...`;
}

function tokenize(text) {
  const normalized = normalize(text);
  if (!normalized) return [];

  return [...new Set(
    normalized
      .split(' ')
      .map((word) => word.trim())
      .filter((word) => word.length > 1)
  )];
}

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[“”‘’"'`]/g, '')
    .replace(/[^a-z0-9\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function scrollToResult() {
  els.result.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
