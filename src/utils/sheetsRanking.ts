import gameConfig from '../data/gameConfig.json';
import { DifficultyId } from './storage';

export interface RankingEntry {
  weekId: string;
  playerName: string;
  score: number;
  difficultyLabel: string;
  submittedAt: string;
  accountEmail: string;
}

export interface SpreadsheetMeta {
  spreadsheetId: string;
  title: string;
  sheets: string[];
}

export interface WeekInfo {
  weekId: string;
  label: string;
  rangeLabel: string;
}

const RANKING_HEADERS = ['Semana', 'Jogador', 'Pontuação', 'Dificuldade', 'Data', 'Conta'];

export function getCurrentWeekInfo(now = new Date()): WeekInfo {
  // Compute ISO 8601 week (Monday start)
  const utc = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  const isoYear = utc.getUTCFullYear();
  const weekId = `${isoYear}-W${String(weekNo).padStart(2, '0')}`;

  // Monday & Sunday of current local week
  const localDay = now.getDay() || 7;
  const monday = new Date(now);
  monday.setDate(now.getDate() - localDay + 1);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);

  const fmt = (d: Date) =>
    `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;

  return {
    weekId,
    label: `Semana ${weekNo} · ${isoYear}`,
    rangeLabel: `${fmt(monday)} – ${fmt(sunday)}`,
  };
}

export function extractSpreadsheetId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (urlMatch?.[1]) {
    return urlMatch[1];
  }

  if (/^[a-zA-Z0-9-_]{20,}$/.test(trimmed)) {
    return trimmed;
  }

  return null;
}

function encodeSheetRange(sheetName: string, cellRange: string): string {
  const escaped = sheetName.replace(/'/g, "''");
  return encodeURIComponent(`'${escaped}'!${cellRange}`);
}

export async function fetchSpreadsheetMeta(
  accessToken: string,
  spreadsheetId: string
): Promise<SpreadsheetMeta> {
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}?fields=properties.title,sheets.properties.title`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    const msg = errBody?.error?.message || `Erro ${res.status} ao acessar a planilha.`;
    throw new Error(msg);
  }

  const data = (await res.json()) as {
    properties?: { title?: string };
    sheets?: Array<{ properties?: { title?: string } }>;
  };

  const sheets = (data.sheets ?? [])
    .map((s) => s.properties?.title)
    .filter((name): name is string => Boolean(name));

  if (sheets.length === 0) {
    throw new Error('A planilha não possui abas válidas.');
  }

  return {
    spreadsheetId,
    title: data.properties?.title || 'Planilha de Ranking',
    sheets,
  };
}

export async function createRankingSpreadsheet(accessToken: string): Promise<SpreadsheetMeta> {
  const sheetName = 'RankingSemanal';
  const createRes = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: {
        title: 'Chama do Mago — Ranking Semanal',
        locale: 'pt_BR',
      },
      sheets: [
        {
          properties: {
            title: sheetName,
            gridProperties: {
              frozenRowCount: 1,
            },
          },
        },
      ],
    }),
  });

  if (!createRes.ok) {
    const errBody = await createRes.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || 'Não foi possível criar a planilha no Google Sheets.');
  }

  const created = (await createRes.json()) as {
    spreadsheetId: string;
    properties?: { title?: string };
  };

  const spreadsheetId = created.spreadsheetId;
  const range = encodeSheetRange(sheetName, 'A1:F1');

  await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${range}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        values: [RANKING_HEADERS],
      }),
    }
  );

  return {
    spreadsheetId,
    title: created.properties?.title || 'Chama do Mago — Ranking Semanal',
    sheets: [sheetName],
  };
}

export async function fetchWeeklyRanking(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
  weekId = getCurrentWeekInfo().weekId
): Promise<RankingEntry[]> {
  const range = encodeSheetRange(sheetName, 'A1:F1000');
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${range}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || 'Erro ao carregar o ranking do Google Sheets.');
  }

  const data = (await res.json()) as { values?: string[][] };
  const rows = data.values ?? [];
  if (rows.length === 0) {
    return [];
  }

  // Skip header row if column A looks like a header
  const startIdx = rows[0]?.[0]?.toLowerCase() === 'semana' ? 1 : 0;
  const entries: RankingEntry[] = [];

  for (let i = startIdx; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.length < 3) continue;
    const rowWeek = String(row[0] ?? '').trim();
    const playerName = String(row[1] ?? 'Mago').trim();
    const score = Number(row[2]);
    const difficultyLabel = String(row[3] ?? 'Mago').trim();
    const submittedAt = String(row[4] ?? '').trim();
    const accountEmail = String(row[5] ?? '').trim();

    if (!Number.isFinite(score)) continue;
    if (rowWeek !== weekId) continue;

    entries.push({
      weekId: rowWeek,
      playerName: playerName || 'Mago',
      score,
      difficultyLabel,
      submittedAt,
      accountEmail,
    });
  }

  entries.sort((a, b) => b.score - a.score);
  return entries;
}

export async function appendRankingEntry(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
  params: {
    playerName: string;
    score: number;
    difficulty: DifficultyId;
    accountEmail: string;
  }
): Promise<void> {
  // Check if A1 is empty first so connected blank spreadsheets get clean headers
  const checkRange = encodeSheetRange(sheetName, 'A1:F1');
  const checkRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${checkRange}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (checkRes.ok) {
    const checkData = (await checkRes.json()) as { values?: string[][] };
    if (!checkData.values || checkData.values.length === 0) {
      await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
          spreadsheetId
        )}/values/${checkRange}?valueInputOption=USER_ENTERED`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ values: [RANKING_HEADERS] }),
        }
      );
    }
  }

  const week = getCurrentWeekInfo();
  const difficultyLabel = gameConfig.difficulties[params.difficulty]?.label ?? params.difficulty;
  const nowIso = new Date().toLocaleString('pt-BR');
  const appendRange = encodeSheetRange(sheetName, 'A:F');

  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${appendRange}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        values: [
          [
            week.weekId,
            params.playerName.trim() || 'Mago Anônimo',
            params.score,
            difficultyLabel,
            nowIso,
            params.accountEmail,
          ],
        ],
      }),
    }
  );

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || 'Erro ao enviar pontuação para o Google Sheets.');
  }
}
