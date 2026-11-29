import gameConfig from '../data/gameConfig.json';

export type DifficultyId = keyof typeof gameConfig.difficulties;

export interface RunRecord {
  score: number;
  difficulty: DifficultyId;
  timestamp: string;
}

export interface SaveData {
  highScores: Record<DifficultyId, number>;
  overallBest: number;
  totalRuns: number;
  lastScore: number;
  selectedDifficulty: DifficultyId;
  soundEnabled: boolean;
  recentRuns: RunRecord[];
  playerName: string;
  spreadsheetId: string;
  spreadsheetTitle: string;
  sheetName: string;
}

const DEFAULT_SAVE_DATA: SaveData = {
  highScores: {
    aprendiz: 0,
    mago: 0,
    arquimago: 0,
  },
  overallBest: 0,
  totalRuns: 0,
  lastScore: 0,
  selectedDifficulty: 'mago',
  soundEnabled: true,
  recentRuns: [],
  playerName: '',
  spreadsheetId: '',
  spreadsheetTitle: '',
  sheetName: '',
};

export function loadSaveData(): SaveData {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_SAVE_DATA };
  }

  try {
    const raw = window.localStorage.getItem(gameConfig.storageKey);
    if (!raw) {
      return { ...DEFAULT_SAVE_DATA };
    }
    const parsed = JSON.parse(raw) as Partial<SaveData>;
    const selectedDifficulty: DifficultyId =
      parsed.selectedDifficulty && parsed.selectedDifficulty in gameConfig.difficulties
        ? parsed.selectedDifficulty
        : 'mago';

    const highScores: Record<DifficultyId, number> = {
      aprendiz: Number(parsed.highScores?.aprendiz) || 0,
      mago: Number(parsed.highScores?.mago) || 0,
      arquimago: Number(parsed.highScores?.arquimago) || 0,
    };

    const overallBest = Math.max(
      Number(parsed.overallBest) || 0,
      highScores.aprendiz,
      highScores.mago,
      highScores.arquimago
    );

    const recentRuns = Array.isArray(parsed.recentRuns)
      ? parsed.recentRuns
          .filter(
            (item): item is RunRecord =>
              typeof item === 'object' &&
              item !== null &&
              typeof item.score === 'number' &&
              typeof item.difficulty === 'string' &&
              item.difficulty in gameConfig.difficulties &&
              typeof item.timestamp === 'string'
          )
          .slice(0, 5)
      : [];

    return {
      highScores,
      overallBest,
      totalRuns: Math.max(0, Number(parsed.totalRuns) || 0),
      lastScore: Math.max(0, Number(parsed.lastScore) || 0),
      selectedDifficulty,
      soundEnabled: typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : true,
      recentRuns,
      playerName: typeof parsed.playerName === 'string' ? parsed.playerName : '',
      spreadsheetId: typeof parsed.spreadsheetId === 'string' ? parsed.spreadsheetId : '',
      spreadsheetTitle: typeof parsed.spreadsheetTitle === 'string' ? parsed.spreadsheetTitle : '',
      sheetName: typeof parsed.sheetName === 'string' ? parsed.sheetName : '',
    };
  } catch {
    return { ...DEFAULT_SAVE_DATA };
  }
}

export function persistSaveData(data: SaveData): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(gameConfig.storageKey, JSON.stringify(data));
  } catch {
    // Ignore storage quota or private mode restrictions silently
  }
}

export function recordCompletedRun(
  current: SaveData,
  score: number,
  difficulty: DifficultyId
): { nextData: SaveData; isNewDifficultyRecord: boolean; isNewOverallRecord: boolean } {
  const previousDiffBest = current.highScores[difficulty] ?? 0;
  const isNewDifficultyRecord = score > previousDiffBest;
  const isNewOverallRecord = score > current.overallBest;

  const updatedHighScores: Record<DifficultyId, number> = {
    ...current.highScores,
    [difficulty]: Math.max(previousDiffBest, score),
  };

  const nextData: SaveData = {
    ...current,
    highScores: updatedHighScores,
    overallBest: Math.max(current.overallBest, score),
    totalRuns: current.totalRuns + 1,
    lastScore: score,
    recentRuns: [
      {
        score,
        difficulty,
        timestamp: new Date().toISOString(),
      },
      ...current.recentRuns,
    ].slice(0, 5),
  };

  persistSaveData(nextData);
  return { nextData, isNewDifficultyRecord, isNewOverallRecord };
}

export function clearHighScores(current: SaveData): SaveData {
  const nextData: SaveData = {
    ...DEFAULT_SAVE_DATA,
    selectedDifficulty: current.selectedDifficulty,
    soundEnabled: current.soundEnabled,
    playerName: current.playerName,
    spreadsheetId: current.spreadsheetId,
    spreadsheetTitle: current.spreadsheetTitle,
    sheetName: current.sheetName,
  };
  persistSaveData(nextData);
  return nextData;
}
