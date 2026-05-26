import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pdfParse from 'pdf-parse';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.join(__dirname, 'databbuku');
const PUBLIC_DIR = path.join(__dirname, 'public');
const OUTPUT_FILE = path.join(PUBLIC_DIR, 'database.json');

const REQUIRED_FILES = {
  isiBab: 'isi_bab.pdf',
  soal: 'soal.pdf',
  kunci: 'kunci.txt'
};

async function main() {
  await ensureFolders();

  const database = {
    version: '2.0.0',
    generated_at: new Date().toISOString(),
    struktur: 'databbuku/{nama_mapel}/{nama_bab}/isi_bab.pdf, soal.pdf, kunci.txt',
    mapel: []
  };

  const mapelFolders = await listDirectories(DATA_DIR);

  for (const mapelFolder of mapelFolders) {
    const mapelPath = path.join(DATA_DIR, mapelFolder);
    const babFolders = await listDirectories(mapelPath);

    const mapelData = {
      nama_mapel: mapelFolder,
      daftar_bab: []
    };

    for (const babFolder of babFolders) {
      const babPath = path.join(mapelPath, babFolder);
      const isiBabPath = path.join(babPath, REQUIRED_FILES.isiBab);
      const soalPath = path.join(babPath, REQUIRED_FILES.soal);
      const kunciPath = path.join(babPath, REQUIRED_FILES.kunci);

      const isiBabAda = await exists(isiBabPath);
      const soalAda = await exists(soalPath);
      const kunciAda = await exists(kunciPath);

      const isiBabText = isiBabAda ? await readPdfText(isiBabPath) : '';
      const soalText = soalAda ? await readPdfText(soalPath) : '';
      const kunciText = kunciAda ? await fs.readFile(kunciPath, 'utf8') : '';

      const kunci = parseKunci(kunciText);
      const daftarSoal = parseSoalPilihanGanda(soalText);
      const soalDenganKunci = daftarSoal.map((item) => attachAnswer(item, kunci));

      const babData = {
        nama_bab: babFolder,
        folder: toPosix(path.relative(__dirname, babPath)),
        isi_bab: {
          sumber_file: isiBabAda ? toPosix(path.relative(__dirname, isiBabPath)) : null,
          tersedia: isiBabAda,
          konten: cleanText(isiBabText)
        },
        soal_file: {
          sumber_file: soalAda ? toPosix(path.relative(__dirname, soalPath)) : null,
          tersedia: soalAda,
          jumlah_soal_pg: soalDenganKunci.length
        },
        kunci_file: {
          sumber_file: kunciAda ? toPosix(path.relative(__dirname, kunciPath)) : null,
          tersedia: kunciAda,
          jumlah_kunci: Object.keys(kunci).length
        },
        soal: soalDenganKunci
      };

      mapelData.daftar_bab.push(babData);

      console.log(`[OK] ${mapelFolder}/${babFolder}`);
      console.log(`     isi_bab: ${isiBabAda ? 'ada' : 'tidak ada'} | soal: ${soalAda ? soalDenganKunci.length : 0} | kunci: ${Object.keys(kunci).length}`);
    }

    database.mapel.push(mapelData);
  }

  await fs.writeFile(OUTPUT_FILE, JSON.stringify(database, null, 2), 'utf8');
  console.log(`\nSelesai. Database dibuat di: ${toPosix(path.relative(__dirname, OUTPUT_FILE))}`);
}

async function ensureFolders() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(PUBLIC_DIR, { recursive: true });
}

async function listDirectories(dir) {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, 'id'));
  } catch {
    return [];
  }
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readPdfText(filePath) {
  try {
    const buffer = await fs.readFile(filePath);
    const parsed = await pdfParse(buffer);
    return parsed.text || '';
  } catch (error) {
    console.error(`[ERROR] Gagal membaca PDF: ${filePath}`);
    console.error(error.message);
    return '';
  }
}

function parseKunci(text) {
  const result = {};
  const normalized = String(text || '')
    .replace(/\r/g, '\n')
    .replace(/[\t ]+/g, ' ')
    .trim();

  if (!normalized) return result;

  const lines = normalized.split('\n').map((line) => line.trim()).filter(Boolean);

  for (const line of lines) {
    const match = line.match(/^(\d{1,3})\s*[\.\)\:\-]?\s*([a-eA-E](?:\s*[,/&+]\s*[a-eA-E])*)/);
    if (!match) continue;

    const nomor = Number(match[1]);
    const rawAnswer = match[2]
      .split(/[,/&+]/)
      .map((answer) => answer.trim().toUpperCase())
      .filter((answer) => /^[A-E]$/.test(answer));

    if (rawAnswer.length === 1) {
      result[nomor] = rawAnswer[0];
    } else if (rawAnswer.length > 1) {
      result[nomor] = rawAnswer;
    }
  }

  return result;
}

function parseSoalPilihanGanda(text) {
  const prepared = prepareQuestionText(text);
  const section = extractPilihanGandaSection(prepared);
  const questionRegex = /(?:^|\n)\s*(\d{1,3})\.\s+/g;
  const matches = [...section.matchAll(questionRegex)];
  const questions = [];

  for (let i = 0; i < matches.length; i += 1) {
    const current = matches[i];
    const next = matches[i + 1];
    const nomor = Number(current[1]);
    const blockStart = current.index + current[0].length;
    const blockEnd = next ? next.index : section.length;
    const block = section.slice(blockStart, blockEnd).trim();

    const parsed = parseQuestionBlock(block);

    if (parsed.pertanyaan && Object.keys(parsed.opsi).length >= 2) {
      questions.push({
        nomor,
        pertanyaan: parsed.pertanyaan,
        opsi: parsed.opsi,
        jawaban: null,
        jawaban_teks: null,
        status_kunci: 'belum_ada_kunci'
      });
    }
  }

  return questions;
}

function prepareQuestionText(text) {
  return String(text || '')
    .replace(/\r/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[\u00AD\uFFFD]/g, '')
    .replace(/([A-Za-zÀ-ž])\-\s*\n\s*([A-Za-zÀ-ž])/g, '$1$2')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractPilihanGandaSection(text) {
  const startMatch = text.match(/A\.\s*Pilihan\s+Ganda/i);
  const endMatch = text.match(/\n\s*B\.\s*Pilihan\s+Ganda\s+Kompleks/i);

  const start = startMatch ? startMatch.index : 0;
  const end = endMatch ? endMatch.index : text.length;

  return text.slice(start, end).trim();
}

function parseQuestionBlock(block) {
  const optionRegex = /(?:^|\s)([a-eA-E])\.\s+/g;
  const optionMatches = [...block.matchAll(optionRegex)];

  if (optionMatches.length === 0) {
    return {
      pertanyaan: cleanQuestion(block),
      opsi: {}
    };
  }

  const firstOption = optionMatches[0];
  const questionText = block.slice(0, firstOption.index).trim();
  const opsi = {};

  for (let i = 0; i < optionMatches.length; i += 1) {
    const current = optionMatches[i];
    const next = optionMatches[i + 1];
    const label = current[1].toUpperCase();
    const contentStart = current.index + current[0].length;
    const contentEnd = next ? next.index : block.length;
    const optionText = block.slice(contentStart, contentEnd).trim();

    if (/^[A-E]$/.test(label) && optionText) {
      opsi[label] = cleanOption(optionText);
    }
  }

  return {
    pertanyaan: cleanQuestion(questionText),
    opsi
  };
}

function attachAnswer(question, kunci) {
  const answer = kunci[question.nomor] || null;

  if (!answer) {
    return question;
  }

  if (Array.isArray(answer)) {
    return {
      ...question,
      jawaban: answer,
      jawaban_teks: answer.map((label) => question.opsi[label]).filter(Boolean),
      status_kunci: 'ada_kunci'
    };
  }

  return {
    ...question,
    jawaban: answer,
    jawaban_teks: question.opsi[answer] || null,
    status_kunci: 'ada_kunci'
  };
}

function cleanText(text) {
  return String(text || '')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function cleanQuestion(text) {
  return cleanText(text)
    .replace(/^Pilihlah salah satu jawaban yang benar!\s*/i, '')
    .replace(/^Setiap Soal\s+Bernilai.*$/i, '')
    .trim();
}

function cleanOption(text) {
  return cleanText(text)
    .replace(/Setiap Soal\s+Bernilai\s+\d+\s+poin\.?/i, '')
    .trim();
}

function toPosix(filePath) {
  return String(filePath).replace(/\\/g, '/');
}

main().catch((error) => {
  console.error('Build database gagal.');
  console.error(error);
  process.exit(1);
});
