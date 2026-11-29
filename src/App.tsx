import { useState, useEffect, useCallback, useRef } from 'react';
import { User } from 'firebase/auth';
import {
  Volume2,
  VolumeX,
  Pause,
  Play,
  RotateCcw,
  Trophy,
  Flame,
  Trash2,
  RefreshCw,
  ExternalLink,
  Send,
  Link2,
  FilePlus2,
  LogOut,
  Check,
} from 'lucide-react';
import gameConfig from './data/gameConfig.json';
import { GameCanvas, GameState, getDynamicDifficultyParams } from './components/GameCanvas';
import { GoogleSignInButton } from './components/GoogleSignInButton';
import { soundEngine } from './utils/sound';
import {
  DifficultyId,
  SaveData,
  loadSaveData,
  persistSaveData,
  recordCompletedRun,
  clearHighScores,
} from './utils/storage';
import {
  initAuth,
  googleSignIn,
  getAccessToken,
  clearCachedToken,
  logoutGoogle,
} from './utils/googleAuth';
import {
  RankingEntry,
  SpreadsheetMeta,
  getCurrentWeekInfo,
  extractSpreadsheetId,
  fetchSpreadsheetMeta,
  createRankingSpreadsheet,
  fetchWeeklyRanking,
  appendRankingEntry,
} from './utils/sheetsRanking';

const DIFFICULTY_LIST = Object.values(gameConfig.difficulties) as Array<{
  id: DifficultyId;
  label: string;
  description: string;
  gravity: number;
  jumpVelocity: number;
  scrollSpeed: number;
  gapHeight: number;
  minGapHeight: number;
  maxScrollSpeed: number;
  minSpawnDistance: number;
  movingStartScore: number;
  pillarWidth: number;
  spawnDistance: number;
}>;

function getEarnedMedal(score: number) {
  let earned: (typeof gameConfig.medals)[number] | null = null;
  for (const medal of gameConfig.medals) {
    if (score >= medal.minScore) {
      earned = medal;
    }
  }
  return earned;
}

function getActiveRuneTheme(score: number) {
  let active = gameConfig.runeThemes[0];
  for (const theme of gameConfig.runeThemes) {
    if (score >= theme.minScore) {
      active = theme;
    }
  }
  return active;
}

function formatRunTime(iso: string): string {
  try {
    const date = new Date(iso);
    return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export default function App() {
  const [saveData, setSaveData] = useState<SaveData>(() => {
    const loaded = loadSaveData();
    soundEngine.setEnabled(loaded.soundEnabled);
    return loaded;
  });

  const [gameState, setGameState] = useState<GameState>('TITLE_MENU');
  const [score, setScore] = useState(0);
  const [runId, setRunId] = useState(0);
  const [isNewRecord, setIsNewRecord] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  // Google Auth & Sheets Weekly Ranking state
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [sheetUrlInput, setSheetUrlInput] = useState('');
  const [availableTabs, setAvailableTabs] = useState<string[]>([]);
  const [rankingEntries, setRankingEntries] = useState<RankingEntry[]>([]);
  const [rankingLoading, setRankingLoading] = useState(false);
  const [rankingError, setRankingError] = useState<string | null>(null);
  const [isConnectingSheet, setIsConnectingSheet] = useState(false);
  const [showChangeSheet, setShowChangeSheet] = useState(false);

  // End-of-run submission state
  const [submitConfirmOpen, setSubmitConfirmOpen] = useState(false);
  const [isSubmittingScore, setIsSubmittingScore] = useState(false);
  const [scoreSubmitted, setScoreSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const gameOverTimeRef = useRef<number>(0);

  const difficulty = saveData.selectedDifficulty;
  const currentBest = saveData.highScores[difficulty] ?? 0;
  const activePreset = gameConfig.difficulties[difficulty];
  const dynamicParams = getDynamicDifficultyParams(difficulty, score);
  const activeTheme = getActiveRuneTheme(score);
  const currentWeek = getCurrentWeekInfo();

  const loadRankingFromSheets = useCallback(
    async (tokenOverride?: string, idOverride?: string, tabOverride?: string) => {
      const token = tokenOverride || getAccessToken();
      const spreadsheetId = idOverride ?? saveData.spreadsheetId;
      const sheetName = tabOverride ?? saveData.sheetName;

      if (!token || !spreadsheetId || !sheetName) {
        return;
      }

      setRankingLoading(true);
      setRankingError(null);
      try {
        const meta = await fetchSpreadsheetMeta(token, spreadsheetId);
        setAvailableTabs(meta.sheets);
        const validTab = meta.sheets.includes(sheetName) ? sheetName : meta.sheets[0];

        if (validTab !== sheetName || meta.title !== saveData.spreadsheetTitle) {
          setSaveData((prev) => {
            const next = {
              ...prev,
              spreadsheetId,
              spreadsheetTitle: meta.title,
              sheetName: validTab,
            };
            persistSaveData(next);
            return next;
          });
        }

        const entries = await fetchWeeklyRanking(token, spreadsheetId, validTab, currentWeek.weekId);
        setRankingEntries(entries);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Erro ao carregar ranking semanal.';
        setRankingError(msg);
        if (msg.toLowerCase().includes('auth') || msg.includes('401')) {
          clearCachedToken();
          setNeedsAuth(true);
        }
      } finally {
        setRankingLoading(false);
      }
    },
    [saveData.spreadsheetId, saveData.sheetName, saveData.spreadsheetTitle, currentWeek.weekId]
  );

  useEffect(() => {
    const unsubscribe = initAuth(
      (user, token) => {
        setGoogleUser(user);
        setNeedsAuth(false);
        setAuthError(null);
        if (saveData.spreadsheetId && saveData.sheetName) {
          loadRankingFromSheets(token, saveData.spreadsheetId, saveData.sheetName);
        }
      },
      (user) => {
        setGoogleUser(user);
        setNeedsAuth(true);
      }
    );
    return () => unsubscribe();
  }, [loadRankingFromSheets, saveData.spreadsheetId, saveData.sheetName]);

  const handleGoogleLogin = useCallback(async () => {
    setIsLoggingIn(true);
    setAuthError(null);
    try {
      const { user, accessToken } = await googleSignIn();
      setGoogleUser(user);
      setNeedsAuth(false);

      setSaveData((prev) => {
        const nextPlayerName = prev.playerName.trim() || user.displayName || 'Mago';
        const updated = { ...prev, playerName: nextPlayerName };
        persistSaveData(updated);
        return updated;
      });

      if (saveData.spreadsheetId && saveData.sheetName) {
        await loadRankingFromSheets(accessToken, saveData.spreadsheetId, saveData.sheetName);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Falha ao conectar com a conta Google.';
      setAuthError(msg);
    } finally {
      setIsLoggingIn(false);
    }
  }, [loadRankingFromSheets, saveData.spreadsheetId, saveData.sheetName]);

  const handleGoogleLogout = useCallback(async () => {
    await logoutGoogle();
    setGoogleUser(null);
    setNeedsAuth(true);
    setRankingEntries([]);
  }, []);

  const applyConnectedSpreadsheet = useCallback(
    async (meta: SpreadsheetMeta, token: string) => {
      const preferredTab =
        meta.sheets.find((s) => s.toLowerCase().includes('ranking')) ?? meta.sheets[0];
      setAvailableTabs(meta.sheets);
      setShowChangeSheet(false);
      setSheetUrlInput('');
      setSaveData((prev) => {
        const next = {
          ...prev,
          spreadsheetId: meta.spreadsheetId,
          spreadsheetTitle: meta.title,
          sheetName: preferredTab,
        };
        persistSaveData(next);
        return next;
      });
      await loadRankingFromSheets(token, meta.spreadsheetId, preferredTab);
    },
    [loadRankingFromSheets]
  );

  const handleCreateSpreadsheet = useCallback(async () => {
    const token = getAccessToken();
    if (!token) {
      setNeedsAuth(true);
      return;
    }
    setIsConnectingSheet(true);
    setRankingError(null);
    try {
      const meta = await createRankingSpreadsheet(token);
      await applyConnectedSpreadsheet(meta, token);
    } catch (err) {
      setRankingError(err instanceof Error ? err.message : 'Erro ao criar planilha.');
    } finally {
      setIsConnectingSheet(false);
    }
  }, [applyConnectedSpreadsheet]);

  const handleConnectExistingSheet = useCallback(async () => {
    const token = getAccessToken();
    if (!token) {
      setNeedsAuth(true);
      return;
    }
    const parsedId = extractSpreadsheetId(sheetUrlInput);
    if (!parsedId) {
      setRankingError('Cole um link válido do Google Sheets ou o ID da planilha.');
      return;
    }
    setIsConnectingSheet(true);
    setRankingError(null);
    try {
      const meta = await fetchSpreadsheetMeta(token, parsedId);
      await applyConnectedSpreadsheet(meta, token);
    } catch (err) {
      setRankingError(
        err instanceof Error
          ? err.message
          : 'Não foi possível acessar essa planilha. Verifique se ela pertence ou está compartilhada com sua conta.'
      );
    } finally {
      setIsConnectingSheet(false);
    }
  }, [sheetUrlInput, applyConnectedSpreadsheet]);

  const handleSelectTab = useCallback(
    async (nextTab: string) => {
      const token = getAccessToken();
      setSaveData((prev) => {
        const next = { ...prev, sheetName: nextTab };
        persistSaveData(next);
        return next;
      });
      if (token && saveData.spreadsheetId) {
        await loadRankingFromSheets(token, saveData.spreadsheetId, nextTab);
      }
    },
    [loadRankingFromSheets, saveData.spreadsheetId]
  );

  const handleSubmitRunToSheet = useCallback(async () => {
    const token = getAccessToken();
    if (!token || !googleUser) {
      setNeedsAuth(true);
      setSubmitError('Entre com sua conta Google para enviar o resultado.');
      return;
    }
    if (!saveData.spreadsheetId || !saveData.sheetName) {
      setSubmitError('Conecte ou crie a planilha do ranking semanal primeiro.');
      return;
    }

    setIsSubmittingScore(true);
    setSubmitError(null);
    try {
      await appendRankingEntry(token, saveData.spreadsheetId, saveData.sheetName, {
        playerName: saveData.playerName.trim() || googleUser.displayName || 'Mago',
        score,
        difficulty,
        accountEmail: googleUser.email || '',
      });
      setScoreSubmitted(true);
      setSubmitConfirmOpen(false);
      await loadRankingFromSheets(token, saveData.spreadsheetId, saveData.sheetName);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Erro ao enviar pontuação.');
    } finally {
      setIsSubmittingScore(false);
    }
  }, [
    googleUser,
    saveData.spreadsheetId,
    saveData.sheetName,
    saveData.playerName,
    score,
    difficulty,
    loadRankingFromSheets,
  ]);

  const startNewRun = useCallback(() => {
    setScore(0);
    setIsNewRecord(false);
    setConfirmClear(false);
    setSubmitConfirmOpen(false);
    setScoreSubmitted(false);
    setSubmitError(null);
    setRunId((prev) => prev + 1);
    setGameState('PLAYING');
  }, []);

  const returnToMenu = useCallback(() => {
    setScore(0);
    setIsNewRecord(false);
    setSubmitConfirmOpen(false);
    setScoreSubmitted(false);
    setSubmitError(null);
    setGameState('TITLE_MENU');
  }, []);

  const togglePause = useCallback(() => {
    setGameState((prev) => {
      if (prev === 'PLAYING') return 'PAUSED';
      if (prev === 'PAUSED') return 'PLAYING';
      return prev;
    });
  }, []);

  const toggleSound = useCallback(() => {
    setSaveData((prev) => {
      const nextEnabled = !prev.soundEnabled;
      soundEngine.setEnabled(nextEnabled);
      const updated = { ...prev, soundEnabled: nextEnabled };
      persistSaveData(updated);
      return updated;
    });
  }, []);

  const selectDifficulty = useCallback((nextDiff: DifficultyId) => {
    setSaveData((prev) => {
      const updated = { ...prev, selectedDifficulty: nextDiff };
      persistSaveData(updated);
      return updated;
    });
  }, []);

  const updatePlayerName = useCallback((name: string) => {
    setSaveData((prev) => {
      const updated = { ...prev, playerName: name };
      persistSaveData(updated);
      return updated;
    });
  }, []);

  const handleGameOver = useCallback((finalScore: number) => {
    gameOverTimeRef.current = performance.now();
    setScore(finalScore);
    setSubmitConfirmOpen(false);
    setScoreSubmitted(false);
    setSubmitError(null);
    setSaveData((prev) => {
      const { nextData, isNewDifficultyRecord } = recordCompletedRun(
        prev,
        finalScore,
        prev.selectedDifficulty
      );
      setIsNewRecord(isNewDifficultyRecord);
      if (isNewDifficultyRecord && finalScore > 0) {
        setTimeout(() => soundEngine.playNewRecord(), 240);
      }
      return nextData;
    });
    setGameState('GAME_OVER');
  }, []);

  const handleClearStorage = useCallback(() => {
    setSaveData((prev) => clearHighScores(prev));
    setConfirmClear(false);
  }, []);

  // Keyboard shortcuts (ignoring text inputs/selects)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;

      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') {
        return;
      }

      if (e.code === 'KeyP' || e.code === 'Escape') {
        if (gameState === 'PLAYING' || gameState === 'PAUSED') {
          e.preventDefault();
          togglePause();
        }
        return;
      }

      if (e.code === 'Space' || e.code === 'Enter') {
        if (activeTag === 'BUTTON' && e.code === 'Enter') {
          return;
        }

        if (gameState === 'TITLE_MENU') {
          e.preventDefault();
          startNewRun();
        } else if (gameState === 'GAME_OVER') {
          if (performance.now() - gameOverTimeRef.current > 350) {
            e.preventDefault();
            startNewRun();
          }
        } else if (gameState === 'PAUSED' && e.code === 'Enter') {
          e.preventDefault();
          togglePause();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [gameState, startNewRun, togglePause]);

  const earnedMedal = getEarnedMedal(score);

  return (
    <div className="min-h-screen bg-[#080d1a] text-slate-100 flex flex-col">
      {/* Top Bar */}
      <header className="w-full border-b border-white/10 bg-[#0b1122]/90">
        <div className="mx-auto max-w-[1160px] px-4 sm:px-6 h-16 flex items-center justify-between gap-4 sm:gap-8">
          <a
            href="#arena"
            onClick={(e) => {
              e.preventDefault();
              returnToMenu();
            }}
            className="font-display text-lg sm:text-xl font-bold tracking-wide text-amber-100 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded-sm"
          >
            {gameConfig.title}
          </a>

          <div className="hidden md:flex items-center gap-3 text-sm text-slate-300 whitespace-nowrap shrink-0">
            <span>
              Modo: <strong className="font-semibold text-slate-100">{activePreset.label}</strong>
            </span>
            <span aria-hidden="true" className="text-slate-600">
              ·
            </span>
            <span>
              Recorde ({activePreset.label}):{' '}
              <strong className="font-mono-nums font-bold text-amber-400">{currentBest}</strong>
            </span>
            <span aria-hidden="true" className="text-slate-600">
              ·
            </span>
            <span>
              Recorde Geral:{' '}
              <strong className="font-mono-nums font-bold text-emerald-400">{saveData.overallBest}</strong>
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {(gameState === 'PLAYING' || gameState === 'PAUSED') && (
              <button
                type="button"
                onClick={togglePause}
                className="inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 py-2 text-sm font-medium text-slate-200 bg-slate-800/80 hover:bg-slate-700/80 border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              >
                {gameState === 'PAUSED' ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
                <span>{gameState === 'PAUSED' ? 'Continuar' : 'Pausar'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={toggleSound}
              aria-label={saveData.soundEnabled ? 'Desativar som' : 'Ativar som'}
              className="inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 py-2 text-sm font-medium text-slate-200 bg-slate-800/80 hover:bg-slate-700/80 border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            >
              {saveData.soundEnabled ? (
                <Volume2 className="w-4 h-4 text-amber-400" />
              ) : (
                <VolumeX className="w-4 h-4 text-slate-400" />
              )}
              <span className="hidden sm:inline">{saveData.soundEnabled ? 'Som Ligado' : 'Sem Som'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main id="arena" className="flex-1 w-full mx-auto max-w-[1160px] px-4 sm:px-6 py-5 sm:py-7 flex flex-col gap-6">
        {/* Game Arena Container */}
        <section
          aria-label="Arena de Jogo"
          className="relative w-full aspect-[16/9] min-h-[260px] rounded-xl overflow-hidden border border-white/12 bg-[#070b19] shadow-2xl"
        >
          <GameCanvas
            gameState={gameState}
            difficulty={difficulty}
            runId={runId}
            onScoreChange={setScore}
            onGameOver={handleGameOver}
          />

          {/* In-Game Score & Dynamic Intensity HUD */}
          {gameState === 'PLAYING' && (
            <div className="pointer-events-none absolute top-3.5 left-0 right-0 flex flex-col items-center">
              <div
                className="font-mono-nums text-4xl sm:text-5xl font-bold text-amber-100 drop-shadow-[0_3px_10px_rgba(0,0,0,0.85)]"
                aria-live="polite"
              >
                {score}
              </div>
              <div className="mt-1 flex items-center gap-2 text-xs font-medium text-slate-200/90 drop-shadow-[0_2px_4px_rgba(0,0,0,0.95)]">
                <span>
                  Nível {activeTheme.level} · {activeTheme.name}
                </span>
                {score >= activePreset.movingStartScore && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-amber-300">Pilares Móveis</span>
                  </>
                )}
                {score > currentBest && currentBest > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-emerald-300 font-semibold">Novo Recorde</span>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Title Menu Overlay */}
          {gameState === 'TITLE_MENU' && (
            <div className="absolute inset-0 flex items-center justify-center sm:justify-end p-4 sm:p-8 lg:p-10 bg-gradient-to-r from-transparent via-[#080d1a]/55 to-[#080d1a]/92">
              <div className="w-full max-w-[440px] rounded-xl bg-[#0e162b]/95 border border-white/12 p-5 sm:p-6 shadow-xl">
                <h1
                  className="font-display text-2xl sm:text-3xl font-bold text-amber-100 tracking-wide"
                  style={{ textWrap: 'balance' }}
                >
                  Chama do Mago
                </h1>
                <p className="mt-2 text-sm text-slate-300 leading-relaxed">
                  Guie a bola de fogo pelos pilares arcanos sem tocá-los. A cada ponto, a velocidade
                  aumenta, os vãos estreitam e pilares móveis surgem no caminho.
                </p>

                <div className="mt-4">
                  <span className="block text-xs font-medium text-slate-400 mb-2">
                    Dificuldade Inicial
                  </span>
                  <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-900/90 rounded-lg border border-white/10">
                    {DIFFICULTY_LIST.map((item) => {
                      const active = item.id === difficulty;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => selectDifficulty(item.id)}
                          className={`min-h-[38px] px-2.5 py-1.5 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                            active
                              ? 'bg-amber-500 text-slate-950 font-semibold shadow-sm'
                              : 'text-slate-300 hover:text-white hover:bg-slate-800/70'
                          }`}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-2 text-xs text-slate-400">{activePreset.description}</p>
                </div>

                <div className="mt-4 pt-3 border-t border-white/10 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-300">
                  <span>
                    Recorde neste modo:{' '}
                    <strong className="font-mono-nums text-amber-400">{currentBest}</strong>
                  </span>
                  <span aria-hidden="true" className="text-slate-600">
                    ·
                  </span>
                  <span>
                    Partidas jogadas:{' '}
                    <strong className="font-mono-nums text-slate-100">{saveData.totalRuns}</strong>
                  </span>
                </div>

                <div className="mt-5">
                  <button
                    type="button"
                    onClick={startNewRun}
                    className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm sm:text-base font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 active:bg-amber-500 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
                  >
                    <Flame className="w-4 h-4" />
                    <span>Jogar</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Paused Overlay */}
          {gameState === 'PAUSED' && (
            <div className="absolute inset-0 flex items-center justify-center p-4 bg-[#080d1a]/75 backdrop-blur-[2px]">
              <div className="w-full max-w-[340px] rounded-xl bg-[#0e162b] border border-white/12 p-6 text-center shadow-2xl">
                <h2 className="font-display text-2xl font-bold text-slate-100">Jogo Pausado</h2>
                <p className="mt-1.5 text-sm text-slate-400">
                  Pontuação atual: <strong className="font-mono-nums text-amber-300">{score}</strong>
                </p>
                <div className="mt-5 flex flex-col gap-2.5">
                  <button
                    type="button"
                    onClick={togglePause}
                    className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
                  >
                    <Play className="w-4 h-4" />
                    <span>Continuar</span>
                  </button>
                  <button
                    type="button"
                    onClick={returnToMenu}
                    className="w-full min-h-[42px] inline-flex items-center justify-center px-5 py-2 text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                  >
                    Menu Principal
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Game Over Modal with Optional Weekly Ranking Submission */}
          {gameState === 'GAME_OVER' && (
            <div className="absolute inset-0 flex items-center justify-center p-3 sm:p-4 bg-[#080d1a]/80 backdrop-blur-[2px] overflow-y-auto">
              <div className="w-full max-w-[440px] rounded-xl bg-[#0e162b] border border-white/12 p-5 shadow-2xl">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h2 className="font-display text-xl sm:text-2xl font-bold text-slate-100">
                      {isNewRecord && score > 0 ? 'Novo Recorde!' : 'Chama Extinguida'}
                    </h2>
                    <p className="mt-1 text-xs text-slate-400">
                      Modo {activePreset.label} · Nível {activeTheme.level}
                      {earnedMedal ? ` · ${earnedMedal.tier}: ${earnedMedal.label}` : ''}
                    </p>
                  </div>
                  {isNewRecord && score > 0 ? (
                    <Trophy className="w-6 h-6 text-amber-400 shrink-0" />
                  ) : null}
                </div>

                <div className="mt-3.5 grid grid-cols-3 gap-3 pt-3.5 border-t border-white/10">
                  <div>
                    <span className="block text-xs text-slate-400">Pontuação</span>
                    <span className="mt-0.5 block font-mono-nums text-2xl sm:text-3xl font-bold text-amber-300">
                      {score}
                    </span>
                  </div>
                  <div>
                    <span className="block text-xs text-slate-400">Recorde</span>
                    <span className="mt-0.5 block font-mono-nums text-2xl sm:text-3xl font-bold text-emerald-400">
                      {currentBest}
                    </span>
                  </div>
                  <div>
                    <span className="block text-xs text-slate-400">Vão Final</span>
                    <span className="mt-0.5 block font-mono-nums text-2xl sm:text-3xl font-bold text-slate-200">
                      {Math.round(dynamicParams.gapHeight)}px
                    </span>
                  </div>
                </div>

                {/* Optional Weekly Ranking Submission */}
                <div className="mt-4 pt-3.5 border-t border-white/10">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-xs font-semibold text-slate-200">
                      Ranking Semanal ({currentWeek.label})
                    </span>
                    <span className="text-xs text-slate-400">Opcional</span>
                  </div>

                  {scoreSubmitted ? (
                    <div className="flex items-center gap-2 text-xs font-medium text-emerald-300 py-2">
                      <Check className="w-4 h-4 shrink-0" />
                      <span>Resultado enviado para a planilha do ranking semanal!</span>
                    </div>
                  ) : needsAuth ? (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <p className="text-xs text-slate-400">
                        Entre com Google para enviar sua pontuação à planilha.
                      </p>
                      <GoogleSignInButton
                        onClick={handleGoogleLogin}
                        disabled={isLoggingIn}
                        label={isLoggingIn ? 'Entrando...' : 'Entrar com Google'}
                      />
                    </div>
                  ) : !saveData.spreadsheetId ? (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <p className="text-xs text-slate-400">
                        Crie sua planilha semanal para registrar este resultado.
                      </p>
                      <button
                        type="button"
                        onClick={handleCreateSpreadsheet}
                        disabled={isConnectingSheet}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs font-semibold text-slate-950 bg-emerald-400 hover:bg-emerald-300 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <FilePlus2 className="w-3.5 h-3.5" />
                        <span>{isConnectingSheet ? 'Criando...' : 'Criar Planilha'}</span>
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={saveData.playerName}
                          onChange={(e) => updatePlayerName(e.target.value)}
                          placeholder="Seu nome no ranking"
                          maxLength={28}
                          aria-label="Seu nome no ranking"
                          className="flex-1 min-w-0 min-h-[40px] px-3 py-1.5 text-sm text-slate-100 bg-slate-900 border border-white/15 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-400"
                        />
                        {!submitConfirmOpen && (
                          <button
                            type="button"
                            onClick={() => setSubmitConfirmOpen(true)}
                            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs sm:text-sm font-semibold text-slate-950 bg-emerald-400 hover:bg-emerald-300 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>Enviar Resultado</span>
                          </button>
                        )}
                      </div>

                      {submitConfirmOpen && (
                        <div className="p-2.5 rounded-lg bg-slate-900/90 border border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <span className="text-xs text-slate-300">
                            Adicionar <strong className="font-mono-nums text-amber-300">{score} pts</strong> em{' '}
                            <strong>{saveData.spreadsheetTitle}</strong> ({saveData.sheetName})?
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={handleSubmitRunToSheet}
                              disabled={isSubmittingScore}
                              className="min-h-[34px] px-3 py-1 text-xs font-semibold text-slate-950 bg-emerald-400 hover:bg-emerald-300 rounded-md whitespace-nowrap cursor-pointer"
                            >
                              {isSubmittingScore ? 'Enviando...' : 'Confirmar'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setSubmitConfirmOpen(false)}
                              disabled={isSubmittingScore}
                              className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-slate-300 hover:text-white rounded-md whitespace-nowrap cursor-pointer"
                            >
                              Cancelar
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {submitError && <p className="mt-1.5 text-xs text-rose-400">{submitError}</p>}
                </div>

                <div className="mt-4 pt-3.5 border-t border-white/10 flex flex-col sm:flex-row gap-2.5">
                  <button
                    type="button"
                    onClick={startNewRun}
                    className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>Jogar Novamente</span>
                  </button>
                  <button
                    type="button"
                    onClick={returnToMenu}
                    className="min-h-[44px] inline-flex items-center justify-center px-4 py-2.5 text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                  >
                    Menu Principal
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Weekly Ranking Section (Google Sheets Integration) */}
        <section
          aria-label="Ranking Semanal no Google Sheets"
          className="rounded-xl bg-[#0e162b] border border-white/10 p-5 sm:p-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-white/10">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-100">
                Ranking Semanal · Google Sheets
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">
                {currentWeek.label} ({currentWeek.rangeLabel})
                {googleUser?.email ? ` · Conta: ${googleUser.email}` : ''}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!needsAuth && saveData.spreadsheetId && (
                <>
                  <button
                    type="button"
                    onClick={() => loadRankingFromSheets()}
                    disabled={rankingLoading}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${rankingLoading ? 'animate-spin' : ''}`} />
                    <span>Atualizar</span>
                  </button>
                  <a
                    href={`https://docs.google.com/spreadsheets/d/${saveData.spreadsheetId}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs sm:text-sm font-medium text-amber-200 bg-slate-800 hover:bg-slate-700 border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Abrir Planilha</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => setShowChangeSheet((prev) => !prev)}
                    className="inline-flex items-center justify-center min-h-[40px] px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-300 hover:text-white bg-slate-800/60 hover:bg-slate-700/70 border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Trocar Planilha
                  </button>
                </>
              )}

              {!needsAuth && googleUser && (
                <button
                  type="button"
                  onClick={handleGoogleLogout}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-300 hover:text-rose-300 bg-slate-800/60 hover:bg-slate-800 border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sair</span>
                </button>
              )}
            </div>
          </div>

          {authError && <p className="mt-3 text-xs text-rose-400">{authError}</p>}
          {rankingError && <p className="mt-3 text-xs text-rose-400">{rankingError}</p>}

          {needsAuth ? (
            <div className="mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="text-sm text-slate-300 max-w-xl">
                <p>
                  Conecte sua conta Google para criar ou vincular uma planilha do Google Sheets e
                  acompanhar o ranking semanal dentro do jogo.
                </p>
              </div>
              <GoogleSignInButton
                onClick={handleGoogleLogin}
                disabled={isLoggingIn}
                label={isLoggingIn ? 'Conectando...' : 'Entrar com Google'}
              />
            </div>
          ) : !saveData.spreadsheetId || showChangeSheet ? (
            <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="space-y-2.5">
                <h3 className="text-sm font-semibold text-slate-100">
                  Criar Nova Planilha Automática
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Cria a planilha <strong>Chama do Mago — Ranking Semanal</strong> diretamente no
                  seu Google Sheets já com as colunas configuradas.
                </p>
                <button
                  type="button"
                  onClick={handleCreateSpreadsheet}
                  disabled={isConnectingSheet}
                  className="inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2 text-sm font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FilePlus2 className="w-4 h-4" />
                  <span>{isConnectingSheet ? 'Criando Planilha...' : 'Criar Planilha do Ranking'}</span>
                </button>
              </div>

              <div className="space-y-2.5">
                <h3 className="text-sm font-semibold text-slate-100">
                  Ou Conectar Planilha Existente (Link / ID)
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Já tem uma planilha no seu Google Sheets? Cole o link completo abaixo para usá-la.
                </p>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={sheetUrlInput}
                    onChange={(e) => setSheetUrlInput(e.target.value)}
                    placeholder="https://docs.google.com/spreadsheets/d/..."
                    aria-label="Link da planilha do Google Sheets"
                    className="flex-1 min-w-0 min-h-[42px] px-3 py-2 text-sm text-slate-100 bg-slate-900 border border-white/15 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-400"
                  />
                  <button
                    type="button"
                    onClick={handleConnectExistingSheet}
                    disabled={isConnectingSheet}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-4 py-2 text-sm font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 border border-white/12 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Link2 className="w-4 h-4" />
                    <span>Conectar</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="mt-4">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-3 text-xs text-slate-400">
                <span>
                  Planilha conectada:{' '}
                  <strong className="text-slate-200">{saveData.spreadsheetTitle || saveData.spreadsheetId}</strong>
                  {' · '}Aba: <strong className="text-slate-200">{saveData.sheetName}</strong>
                </span>
                {availableTabs.length > 1 && (
                  <label className="inline-flex items-center gap-2">
                    <span>Selecionar aba:</span>
                    <select
                      value={saveData.sheetName}
                      onChange={(e) => handleSelectTab(e.target.value)}
                      className="px-2.5 py-1 text-xs text-slate-100 bg-slate-900 border border-white/15 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-400"
                    >
                      {availableTabs.map((tab) => (
                        <option key={tab} value={tab}>
                          {tab}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              {rankingLoading ? (
                <p className="py-6 text-sm text-slate-400">Carregando ranking semanal...</p>
              ) : rankingEntries.length === 0 ? (
                <p className="py-6 text-sm text-slate-400">
                  Nenhuma pontuação registrada nesta semana ainda. Jogue uma partida e envie seu
                  resultado ao final!
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-white/10 text-xs text-slate-400">
                        <th className="py-2.5 pr-3 font-medium w-12">#</th>
                        <th className="py-2.5 pr-4 font-medium">Jogador</th>
                        <th className="py-2.5 pr-4 font-medium">Modo</th>
                        <th className="py-2.5 pr-4 font-medium text-right">Pontuação</th>
                        <th className="py-2.5 font-medium text-right">Enviado em</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {rankingEntries.slice(0, 10).map((entry, idx) => (
                        <tr key={`${entry.playerName}-${entry.submittedAt}-${idx}`}>
                          <td className="py-2.5 pr-3 font-mono-nums font-bold text-slate-300">
                            {idx + 1}º
                          </td>
                          <td className="py-2.5 pr-4 font-medium text-slate-100">
                            {entry.playerName}
                          </td>
                          <td className="py-2.5 pr-4 text-slate-300">{entry.difficultyLabel}</td>
                          <td className="py-2.5 pr-4 font-mono-nums font-bold text-amber-300 text-right">
                            {entry.score}
                          </td>
                          <td className="py-2.5 font-mono-nums text-xs text-slate-400 text-right">
                            {entry.submittedAt || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Local Records & Progressive Difficulty / Controls */}
        <section className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="rounded-xl bg-[#0e162b] border border-white/10 p-5">
            <div className="flex items-center justify-between gap-4 pb-3 border-b border-white/10">
              <h2 className="font-display text-base font-bold text-slate-100">
                Recordes Locais no Navegador
              </h2>
              {saveData.totalRuns > 0 && !confirmClear && (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-rose-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded px-1.5 py-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Limpar Recordes</span>
                </button>
              )}
              {confirmClear && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleClearStorage}
                    className="text-xs font-semibold text-rose-300 hover:text-rose-200 bg-rose-950/60 border border-rose-500/30 px-2.5 py-1 rounded whitespace-nowrap cursor-pointer"
                  >
                    Confirmar
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="text-xs font-medium text-slate-300 hover:text-white px-2 py-1 rounded whitespace-nowrap cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
              )}
            </div>

            <div className="mt-4 grid grid-cols-3 gap-4">
              {DIFFICULTY_LIST.map((item) => (
                <div key={item.id}>
                  <span className="block text-xs text-slate-400">{item.label}</span>
                  <span className="mt-1 block font-mono-nums text-2xl font-bold text-slate-100">
                    {saveData.highScores[item.id] ?? 0}
                  </span>
                </div>
              ))}
            </div>

            <div className="mt-4 pt-3 border-t border-white/10">
              <span className="block text-xs font-medium text-slate-400 mb-2">
                Últimas Partidas
              </span>
              {saveData.recentRuns.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Nenhuma partida concluída ainda. Seus recordes locais serão salvos automaticamente.
                </p>
              ) : (
                <ul className="divide-y divide-white/5 text-xs">
                  {saveData.recentRuns.map((run, idx) => (
                    <li
                      key={`${run.timestamp}-${idx}`}
                      className="py-1.5 flex items-center justify-between gap-4"
                    >
                      <span className="text-slate-300">
                        {gameConfig.difficulties[run.difficulty]?.label ?? run.difficulty}
                        {formatRunTime(run.timestamp) ? ` · ${formatRunTime(run.timestamp)}` : ''}
                      </span>
                      <span className="font-mono-nums font-semibold text-amber-300">
                        {run.score} {run.score === 1 ? 'ponto' : 'pontos'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="rounded-xl bg-[#0e162b] border border-white/10 p-5 flex flex-col justify-between gap-4">
            <div>
              <h2 className="font-display text-base font-bold text-slate-100 pb-3 border-b border-white/10">
                Escalada de Dificuldade e Controles
              </h2>
              <div className="mt-3 space-y-2 text-sm text-slate-300">
                <p>
                  <strong className="text-slate-100">Progressão Dinâmica:</strong> Conforme você
                  pontua, o jogo acelera, estreita o vão entre pilares, reduz a distância entre
                  obstáculos, intensifica a gravidade e ativa pilares que flutuam verticalmente.
                </p>
                <p>
                  <strong className="text-slate-100">Comandos:</strong> Clique, toque na tela,{' '}
                  <kbd className="px-1.5 py-0.5 text-xs font-mono-nums bg-slate-800 border border-white/15 rounded">
                    Espaço
                  </kbd>
                  ,{' '}
                  <kbd className="px-1.5 py-0.5 text-xs font-mono-nums bg-slate-800 border border-white/15 rounded">
                    ↑
                  </kbd>{' '}
                  ou{' '}
                  <kbd className="px-1.5 py-0.5 text-xs font-mono-nums bg-slate-800 border border-white/15 rounded">
                    W
                  </kbd>{' '}
                  · Pausar:{' '}
                  <kbd className="px-1.5 py-0.5 text-xs font-mono-nums bg-slate-800 border border-white/15 rounded">
                    P
                  </kbd>
                </p>
              </div>
            </div>

            <div className="pt-3 border-t border-white/10">
              <span className="block text-xs font-medium text-slate-400 mb-2">
                Medalhas por Pontuação
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                {gameConfig.medals.map((medal) => (
                  <div key={medal.id}>
                    <span className="block font-semibold" style={{ color: medal.color }}>
                      {medal.tier}
                    </span>
                    <span className="block text-slate-300 mt-0.5">{medal.label}</span>
                    <span className="block font-mono-nums text-slate-500 mt-0.5">
                      {medal.minScore}+ pts
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
