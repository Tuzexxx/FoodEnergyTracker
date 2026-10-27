import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useStore, EXERCISE_BONUS_KCAL, EXERCISE_BONUS_PROTEIN } from '../store/useStore';
import {
    BrainCircuit,
    Activity,
    AlertTriangle,
    ShieldCheck,
    Zap,
    RefreshCw,
    CheckCircle2,
    Flame,
    Lock,
    Crown,
    LogIn,
    Copy,
    Check
} from 'lucide-react';
import { playSound } from '../utils/audio';
import { isSupabaseConfigured, supabase } from '../utils/supabase';
import { getTranslation, Language } from '../utils/i18n';
import { isVipUser } from '../utils/vip';
import { calculateMacroDistribution } from '../utils/calorieFormula';

interface MetabolicLeak {
    title: string;
    description: string;
    severity: 'high' | 'medium' | 'low';
}

interface CoachAnalysisResult {
    type: 'success';
    grade: string;
    score: number;
    verdict: string;
    macroIntegrity: {
        status: 'PASS' | 'WARNING' | 'CRITICAL';
        score: number;
        comment: string;
    };
    nutrientTiming: {
        status: 'OPTIMAL' | 'SUBOPTIMAL' | 'CRITICAL';
        comment: string;
    };
    metabolicLeaks: MetabolicLeak[];
    directives: string[];
}

export type CoachingPeriod = 'yesterday' | 'today' | '7d';

const CoachingView: React.FC = () => {
    const [period, setPeriod] = useState<CoachingPeriod>('today');
    const {
        dailyLog,
        consumedKcal,
        consumedProtein,
        targetKcal,
        targetProtein,
        exerciseDay,
        toggleDayExercise,
        customTrainingTargets,
        customRestTargets,
        smartwatchWeeklyBurn,
        profile,
        historicalDays,
        historicalExerciseDays,
        language,
        session,
        lastCoachAuditDate,
        setLastCoachAuditDate
    } = useStore();
    const t = getTranslation(language);

    const [loading, setLoading] = useState(false);
    const [isTranslating, setIsTranslating] = useState(false);
    const [analysis, setAnalysis] = useState<CoachAnalysisResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

    const isAuthenticated = Boolean(session?.user);
    const userEmail = session?.user?.email || null;
    const isVip = isVipUser(userEmail);

    const todayDateStr = new Date().toISOString().split('T')[0];
    const hasUsedDailyLimit = !isVip && lastCoachAuditDate === todayDateStr;

    // Helper: Calculate day macro targets respecting custom cycling
    const getDayTargets = useCallback((isExercise: boolean, fallbackTargetKcal: number = targetKcal, fallbackTargetProtein: number = targetProtein) => {
        const custom = isExercise ? customTrainingTargets : customRestTargets;
        if (custom) {
            const fatGrams = custom.fat ?? Math.max(0, Math.round((custom.kcal - (custom.protein * 4 + custom.carbs * 4)) / 9));
            return {
                targetKcal: custom.kcal,
                targetProtein: custom.protein,
                targetCarbs: custom.carbs,
                targetFat: fatGrams,
                isCustom: true
            };
        }
        const effKcal = fallbackTargetKcal + (isExercise ? EXERCISE_BONUS_KCAL : 0);
        const effProtein = fallbackTargetProtein + (isExercise ? EXERCISE_BONUS_PROTEIN : 0);
        const dist = calculateMacroDistribution(effKcal, effProtein);
        return {
            targetKcal: effKcal,
            targetProtein: effProtein,
            targetCarbs: dist.carbsGrams,
            targetFat: dist.fatGrams,
            isCustom: false
        };
    }, [targetKcal, targetProtein, customTrainingTargets, customRestTargets]);

    // Resolve yesterday data strictly from historicalDays
    const yesterdayDate = useMemo(() => {
        const y = new Date();
        y.setDate(y.getDate() - 1);
        return y;
    }, []);
    const yesterdayDateStr = useMemo(() => yesterdayDate.toDateString(), [yesterdayDate]);
    const yesterdayIso = useMemo(() => yesterdayDate.toISOString().split('T')[0], [yesterdayDate]);

    const yesterdayDay = useMemo(() => {
        if (!historicalDays || historicalDays.length === 0) return null;
        return historicalDays.find(d => {
            const dObj = new Date(d.dateStr);
            return (
                d.dateStr === 'Yesterday' ||
                d.realDateStr === yesterdayDateStr ||
                d.dateStr.startsWith(yesterdayIso) ||
                (!isNaN(dObj.getTime()) && dObj.toDateString() === yesterdayDateStr)
            );
        }) || historicalDays[0];
    }, [historicalDays, yesterdayDateStr, yesterdayIso]);

    const isYesterdayExercise = useMemo(() => {
        if (!yesterdayDay) {
            return Boolean(historicalExerciseDays?.includes(yesterdayDateStr));
        }
        return Boolean(yesterdayDay.exerciseDay) || Boolean(historicalExerciseDays?.includes(yesterdayDay.realDateStr || yesterdayDateStr));
    }, [yesterdayDay, historicalExerciseDays, yesterdayDateStr]);

    // 7-Day Comprehensive Telemetry Aggregator (MacroFactor / Carbon style)
    const weeklyData = useMemo(() => {
        const daysList: Array<{
            dateLabel: string;
            dateStr: string;
            kcal: number;
            protein: number;
            carbs: number;
            fat: number;
            isExercise: boolean;
            targetKcal: number;
            targetProtein: number;
            targetCarbs: number;
            targetFat: number;
            mealsCount: number;
            entries: typeof dailyLog;
            adherenceScore: number;
        }> = [];

        // 1. Include today if meals or calories were logged
        const todayCarbs = Math.round((dailyLog || []).reduce((sum, item) => sum + (item.carbs || 0), 0));
        const todayFat = Math.round((dailyLog || []).reduce((sum, item) => sum + (item.fat || 0), 0));
        const todayTargets = getDayTargets(exerciseDay);

        if ((dailyLog || []).length > 0 || consumedKcal > 0) {
            const todayKcalDiff = Math.abs(consumedKcal - todayTargets.targetKcal);
            const todayProteinDiff = Math.max(0, todayTargets.targetProtein - consumedProtein);
            const todayAdherence = Math.max(0, 100 - Math.round((todayKcalDiff / Math.max(1, todayTargets.targetKcal)) * 50) - Math.round((todayProteinDiff / Math.max(1, todayTargets.targetProtein)) * 50));

            daysList.push({
                dateLabel: t.coaching.today,
                dateStr: new Date().toDateString(),
                kcal: consumedKcal,
                protein: consumedProtein,
                carbs: todayCarbs,
                fat: todayFat,
                isExercise: exerciseDay,
                targetKcal: todayTargets.targetKcal,
                targetProtein: todayTargets.targetProtein,
                targetCarbs: todayTargets.targetCarbs,
                targetFat: todayTargets.targetFat,
                mealsCount: (dailyLog || []).length,
                entries: dailyLog || [],
                adherenceScore: todayAdherence
            });
        }

        // 2. Add historical completed days up to a total of 7 days
        const needed = 7 - daysList.length;
        const validHistorical = (historicalDays || []).slice(0, needed);

        validHistorical.forEach((d) => {
            const isEx = Boolean(d.exerciseDay) || Boolean(historicalExerciseDays?.includes(d.realDateStr || d.dateStr));
            const targets = getDayTargets(isEx, d.targetKcal, d.targetProtein);
            const carbs = Math.round((d.entries || []).reduce((sum, item) => sum + (item.carbs || 0), 0));
            const fat = Math.round((d.entries || []).reduce((sum, item) => sum + (item.fat || 0), 0));

            const kcalDiff = Math.abs(d.kcal - targets.targetKcal);
            const proteinDiff = Math.max(0, targets.targetProtein - d.protein);
            const adherence = Math.max(0, 100 - Math.round((kcalDiff / Math.max(1, targets.targetKcal)) * 50) - Math.round((proteinDiff / Math.max(1, targets.targetProtein)) * 50));

            daysList.push({
                dateLabel: d.dateStr,
                dateStr: d.realDateStr || d.dateStr,
                kcal: d.kcal,
                protein: d.protein,
                carbs,
                fat,
                isExercise: isEx,
                targetKcal: targets.targetKcal,
                targetProtein: targets.targetProtein,
                targetCarbs: targets.targetCarbs,
                targetFat: targets.targetFat,
                mealsCount: d.entries?.length || 0,
                entries: d.entries || [],
                adherenceScore: adherence
            });
        });

        const count = Math.max(1, daysList.length);
        const totalKcal = daysList.reduce((sum, d) => sum + d.kcal, 0);
        const totalProtein = daysList.reduce((sum, d) => sum + d.protein, 0);
        const totalCarbs = daysList.reduce((sum, d) => sum + d.carbs, 0);
        const totalFat = daysList.reduce((sum, d) => sum + d.fat, 0);
        const totalTargetKcal = daysList.reduce((sum, d) => sum + d.targetKcal, 0);
        const totalTargetProtein = daysList.reduce((sum, d) => sum + d.targetProtein, 0);
        const totalTargetCarbs = daysList.reduce((sum, d) => sum + d.targetCarbs, 0);
        const totalTargetFat = daysList.reduce((sum, d) => sum + d.targetFat, 0);
        const totalMeals = daysList.reduce((sum, d) => sum + d.mealsCount, 0);
        const gymDays = daysList.filter(d => d.isExercise).length;
        const restDays = daysList.filter(d => !d.isExercise).length;

        // Days within +-15% calories and protein >= 85% target
        const adheredDays = daysList.filter(d => {
            const kcalRatio = d.kcal / Math.max(1, d.targetKcal);
            const proteinRatio = d.protein / Math.max(1, d.targetProtein);
            return kcalRatio >= 0.85 && kcalRatio <= 1.15 && proteinRatio >= 0.85;
        }).length;

        const adherenceRate = Math.round((adheredDays / count) * 100);

        return {
            daysList,
            daysCount: daysList.length,
            avgKcal: Math.round(totalKcal / count),
            avgProtein: Math.round(totalProtein / count),
            avgCarbs: Math.round(totalCarbs / count),
            avgFat: Math.round(totalFat / count),
            avgTargetKcal: Math.round(totalTargetKcal / count),
            avgTargetProtein: Math.round(totalTargetProtein / count),
            avgTargetCarbs: Math.round(totalTargetCarbs / count),
            avgTargetFat: Math.round(totalTargetFat / count),
            gymDays,
            restDays,
            totalMeals,
            adherenceRate,
            smartwatchBurn: smartwatchWeeklyBurn,
            hasData: daysList.length >= 2 || totalMeals >= 3
        };
    }, [dailyLog, consumedKcal, consumedProtein, exerciseDay, getDayTargets, historicalDays, historicalExerciseDays, smartwatchWeeklyBurn, t.coaching.today]);

    // Active dataset for currently selected period
    const activeData = useMemo(() => {
        if (period === 'yesterday') {
            const yEntries = yesterdayDay?.entries || [];
            const yKcal = yesterdayDay?.kcal || 0;
            const yProtein = yesterdayDay?.protein || 0;
            const yCarbs = Math.round(yEntries.reduce((sum, item) => sum + (item.carbs || 0), 0));
            const yFat = Math.round(yEntries.reduce((sum, item) => sum + (item.fat || 0), 0));
            const targets = getDayTargets(isYesterdayExercise, yesterdayDay?.targetKcal, yesterdayDay?.targetProtein);
            const proteinPulses = yEntries.filter(e => (e.protein || 0) >= 25).length;

            return {
                period: 'yesterday' as const,
                log: yEntries,
                kcal: yKcal,
                protein: yProtein,
                carbs: yCarbs,
                fat: yFat,
                targetKcal: targets.targetKcal,
                targetProtein: targets.targetProtein,
                targetCarbs: targets.targetCarbs,
                targetFat: targets.targetFat,
                isExercise: isYesterdayExercise,
                proteinPulses,
                hasData: Boolean(yesterdayDay && (yEntries.length > 0 || yKcal > 0)),
                dateLabel: yesterdayDay?.dateStr || t.coaching.yesterday
            };
        }

        if (period === '7d') {
            const allEntries = weeklyData.daysList.flatMap(d => d.entries);
            return {
                period: '7d' as const,
                log: allEntries,
                kcal: weeklyData.avgKcal,
                protein: weeklyData.avgProtein,
                carbs: weeklyData.avgCarbs,
                fat: weeklyData.avgFat,
                targetKcal: weeklyData.avgTargetKcal,
                targetProtein: weeklyData.avgTargetProtein,
                targetCarbs: weeklyData.avgTargetCarbs,
                targetFat: weeklyData.avgTargetFat,
                isExercise: weeklyData.gymDays > weeklyData.restDays,
                proteinPulses: allEntries.filter(e => (e.protein || 0) >= 25).length,
                hasData: weeklyData.hasData,
                dateLabel: `${weeklyData.daysCount} d.`
            };
        }

        // Today
        const carbs = Math.round((dailyLog || []).reduce((sum, item) => sum + (item.carbs || 0), 0));
        const fat = Math.round((dailyLog || []).reduce((sum, item) => sum + (item.fat || 0), 0));
        const targets = getDayTargets(exerciseDay);
        const proteinPulses = (dailyLog || []).filter(e => (e.protein || 0) >= 25).length;

        return {
            period: 'today' as const,
            log: dailyLog || [],
            kcal: consumedKcal,
            protein: consumedProtein,
            carbs,
            fat,
            targetKcal: targets.targetKcal,
            targetProtein: targets.targetProtein,
            targetCarbs: targets.targetCarbs,
            targetFat: targets.targetFat,
            isExercise: exerciseDay,
            proteinPulses,
            hasData: (dailyLog || []).length >= 3,
            dateLabel: t.coaching.today
        };
    }, [period, yesterdayDay, isYesterdayExercise, getDayTargets, weeklyData, dailyLog, consumedKcal, consumedProtein, exerciseDay, t.coaching.yesterday, t.coaching.today]);

    // Validation rules
    const canRunToday = (dailyLog || []).length >= 3;
    const canRunPeriodData = period === 'today' ? canRunToday : period === 'yesterday' ? activeData.hasData : weeklyData.hasData;
    const canRunAudit = isAuthenticated && !hasUsedDailyLimit && canRunPeriodData;

    // Granular Cache Key reflecting exact period, date, meal count, macros and workout mode
    const baseScopeKey = useMemo(() => {
        if (period === '7d') {
            return `7d_${weeklyData.daysCount}_${weeklyData.avgKcal}_${weeklyData.avgProtein}_${weeklyData.gymDays}gym_${weeklyData.totalMeals}m`;
        }
        if (period === 'yesterday') {
            const yDateKey = yesterdayDay?.realDateStr || yesterdayDateStr;
            const mealCount = yesterdayDay?.entries?.length || 0;
            const gymTag = isYesterdayExercise ? 'gym' : 'rest';
            return `yesterday_${yDateKey}_${yesterdayDay?.kcal || 0}_${mealCount}_${gymTag}`;
        }
        const todayStr = new Date().toDateString();
        const gymTag = exerciseDay ? 'gym' : 'rest';
        return `today_${todayStr}_${(dailyLog || []).length}_${consumedKcal}_${consumedProtein}_${gymTag}`;
    }, [period, weeklyData, yesterdayDay, yesterdayDateStr, isYesterdayExercise, exerciseDay, dailyLog, consumedKcal, consumedProtein]);

    const cacheKey = useMemo(() => {
        return `macrotrack_coach_${language}_${baseScopeKey}`;
    }, [language, baseScopeKey]);

    // Load from cache or auto-translate from existing language cache when switching languages
    useEffect(() => {
        let isMounted = true;
        const cached = localStorage.getItem(cacheKey);
        if (cached) {
            try {
                setAnalysis(JSON.parse(cached));
                setIsTranslating(false);
                return;
            } catch (e) {
                console.warn('Failed to parse cached coach analysis', e);
            }
        }

        // Check if an analysis exists in any other language for this exact scope
        const allLangs: Language[] = ['en', 'cs', 'de'];
        const otherLangs = allLangs.filter(l => l !== language);
        let candidateAnalysis: CoachAnalysisResult | null = null;

        for (const l of otherLangs) {
            const otherKey = `macrotrack_coach_${l}_${baseScopeKey}`;
            const raw = localStorage.getItem(otherKey);
            if (raw) {
                try {
                    candidateAnalysis = JSON.parse(raw);
                    break;
                } catch (e) {}
            }
        }

        if (candidateAnalysis) {
            // Keep existing analysis immediately visible
            setAnalysis(candidateAnalysis);
            setIsTranslating(true);

            (async () => {
                try {
                    const { data: { session: activeSession } } = isSupabaseConfigured
                        ? await supabase.auth.getSession()
                        : { data: { session: null } };

                    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
                    if (activeSession?.access_token) {
                        headers['Authorization'] = `Bearer ${activeSession.access_token}`;
                    }

                    const res = await fetch('/api/coach-analysis', {
                        method: 'POST',
                        headers,
                        body: JSON.stringify({
                            mode: 'translate',
                            analysis: candidateAnalysis,
                            language
                        })
                    });

                    if (res.ok && isMounted) {
                        const translatedData: CoachAnalysisResult = await res.json();
                        if (translatedData && translatedData.grade) {
                            setAnalysis(translatedData);
                            localStorage.setItem(cacheKey, JSON.stringify(translatedData));
                        }
                    }
                } catch (err) {
                    console.warn('Auto-translate error:', err);
                } finally {
                    if (isMounted) {
                        setIsTranslating(false);
                    }
                }
            })();
        } else {
            setAnalysis(null);
            setIsTranslating(false);
        }

        return () => {
            isMounted = false;
        };
    }, [cacheKey, baseScopeKey, language]);

    const handleGoogleLogin = async () => {
        if (!isSupabaseConfigured) return;
        playSound('click');
        try {
            await supabase.auth.signInWithOAuth({
                provider: 'google',
                options: { redirectTo: window.location.origin }
            });
        } catch (err) {
            console.error('Login error:', err);
        }
    };

    const handleModeToggle = (e: React.MouseEvent) => {
        e.stopPropagation();
        playSound('click');
        if (period === 'today') {
            toggleDayExercise('today');
        } else if (period === 'yesterday') {
            toggleDayExercise('yesterday');
        }
    };

    const handleCopyDirective = (text: string, index: number) => {
        playSound('click');
        navigator.clipboard?.writeText(text);
        setCopiedIndex(index);
        setTimeout(() => setCopiedIndex(null), 2000);
    };

    const runAnalysis = useCallback(async () => {
        if (!canRunAudit) return;

        setLoading(true);
        setError(null);
        playSound('click');

        try {
            const { data: { session: activeSession } } = isSupabaseConfigured
                ? await supabase.auth.getSession()
                : { data: { session: null } };

            if (!activeSession?.access_token) {
                throw new Error(t.coaching.loginRequired);
            }

            const headers: Record<string, string> = {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${activeSession.access_token}`
            };

            const historicalSummary = (historicalDays || []).slice(0, 7).map(d => {
                return `${d.dateStr}: ${d.kcal} kcal, ${d.protein}g protein (${d.entries?.length || 0} meals)`;
            }).join('; ');

            const weeklySummary = period === '7d' ? {
                daysCount: weeklyData.daysCount,
                avgKcal: weeklyData.avgKcal,
                avgProtein: weeklyData.avgProtein,
                avgCarbs: weeklyData.avgCarbs,
                avgFat: weeklyData.avgFat,
                avgTargetKcal: weeklyData.avgTargetKcal,
                avgTargetProtein: weeklyData.avgTargetProtein,
                avgTargetCarbs: weeklyData.avgTargetCarbs,
                avgTargetFat: weeklyData.avgTargetFat,
                gymDays: weeklyData.gymDays,
                restDays: weeklyData.restDays,
                adherenceRate: weeklyData.adherenceRate,
                totalMeals: weeklyData.totalMeals,
                smartwatchBurn: weeklyData.smartwatchBurn,
                dayByDay: weeklyData.daysList.map(d => ({
                    date: d.dateLabel,
                    kcal: d.kcal,
                    protein: d.protein,
                    carbs: d.carbs,
                    fat: d.fat,
                    isExercise: d.isExercise,
                    targetKcal: d.targetKcal,
                    targetProtein: d.targetProtein,
                    meals: d.mealsCount
                }))
            } : null;

            const res = await fetch('/api/coach-analysis', {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    period,
                    dailyLog: activeData.log,
                    consumedKcal: activeData.kcal,
                    consumedProtein: activeData.protein,
                    consumedCarbs: activeData.carbs,
                    consumedFat: activeData.fat,
                    targetKcal: activeData.targetKcal,
                    targetProtein: activeData.targetProtein,
                    targetCarbs: activeData.targetCarbs,
                    targetFat: activeData.targetFat,
                    exerciseDay: activeData.isExercise,
                    weeklySummary,
                    profile,
                    historicalSummary,
                    language: language || 'en'
                })
            });

            if (!res.ok) {
                const errData = await res.json().catch(() => null);
                if (res.status === 401) {
                    throw new Error(t.coaching.loginRequired);
                }
                if (res.status === 429) {
                    throw new Error(errData?.error || t.coaching.dailyLimitReached);
                }
                throw new Error(errData?.error || `Server error: ${res.status}`);
            }

            const data: CoachAnalysisResult = await res.json();
            if (data && data.grade) {
                setAnalysis(data);
                localStorage.setItem(cacheKey, JSON.stringify(data));
                if (!isVip) {
                    setLastCoachAuditDate(todayDateStr);
                }
                playSound('targetHit');
            } else {
                throw new Error(t.coaching.errorMessage);
            }
        } catch (err: any) {
            console.error('Coaching analysis error:', err);
            setError(err.message || t.coaching.errorMessage);
            playSound('error');
        } finally {
            setLoading(false);
        }
    }, [canRunAudit, period, activeData, weeklyData, profile, historicalDays, language, cacheKey, isVip, todayDateStr, setLastCoachAuditDate, t]);

    const getGradeStyle = (grade: string) => {
        if (grade.startsWith('A')) return 'bg-emerald-500 text-white border-emerald-600 shadow-emerald-500/30';
        if (grade.startsWith('B')) return 'bg-indigo-600 text-white border-indigo-700 shadow-indigo-500/30';
        if (grade.startsWith('C')) return 'bg-amber-500 text-white border-amber-600 shadow-amber-500/30';
        return 'bg-signal-red text-white border-red-700 shadow-red-500/30';
    };

    const getStatusBadge = (status: string) => {
        if (status === 'PASS' || status === 'OPTIMAL') {
            return (
                <span className="flex items-center gap-1 text-[10px] font-sans font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                    <ShieldCheck size={12} /> {status}
                </span>
            );
        }
        if (status === 'WARNING' || status === 'SUBOPTIMAL') {
            return (
                <span className="flex items-center gap-1 text-[10px] font-sans font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
                    <AlertTriangle size={12} /> {status}
                </span>
            );
        }
        return (
            <span className="flex items-center gap-1 text-[10px] font-sans font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200">
                <AlertTriangle size={12} /> {status}
            </span>
        );
    };

    // Calculate adherence deltas for Macro Adherence HUD
    const kcalDelta = activeData.kcal - activeData.targetKcal;
    const proteinDelta = activeData.protein - activeData.targetProtein;
    const isKcalOnTrack = Math.abs(kcalDelta) <= Math.round(activeData.targetKcal * 0.1);
    const isProteinOnTrack = activeData.protein >= Math.round(activeData.targetProtein * 0.9);

    const subtitleText = period === 'yesterday'
        ? t.coaching.yesterdaySubtitle
        : period === 'today'
        ? t.coaching.todaySubtitle
        : t.coaching.sevenDaysSubtitle;

    return (
        <div className="w-full flex flex-col gap-5 animate-in fade-in duration-300">
            {/* Header & 3-Way Timeframe Switcher */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                        <h2 className="font-drama text-2xl sm:text-3xl text-brutal-black tracking-tight leading-tight">{t.coaching.title}</h2>
                        {isVip && (
                            <span className="inline-flex items-center gap-1 bg-amber-400/20 text-amber-800 border border-amber-300 px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider shrink-0">
                                <Crown size={11} className="text-amber-600 fill-amber-500" />
                                VIP
                            </span>
                        )}
                    </div>
                    <p className="font-sans text-xs text-brutal-black/50 tracking-wide mt-0.5">
                        {subtitleText}
                    </p>
                </div>

                {/* Switcher */}
                <div className="bg-black/5 p-1 rounded-full border border-black/5 flex items-center gap-0.5 shadow-inner shrink-0 self-start sm:self-auto">
                    <button
                        onClick={() => setPeriod('yesterday')}
                        className={`px-3 py-1 rounded-full font-sans text-[11px] sm:text-xs font-bold uppercase tracking-wider transition-all ${period === 'yesterday' ? 'bg-brutal-black text-off-white shadow-sm' : 'text-brutal-black/50 hover:text-brutal-black'}`}
                    >
                        {t.coaching.yesterday}
                    </button>
                    <button
                        onClick={() => setPeriod('today')}
                        className={`px-3 py-1 rounded-full font-sans text-[11px] sm:text-xs font-bold uppercase tracking-wider transition-all ${period === 'today' ? 'bg-brutal-black text-off-white shadow-sm' : 'text-brutal-black/50 hover:text-brutal-black'}`}
                    >
                        {t.coaching.today}
                    </button>
                    <button
                        onClick={() => setPeriod('7d')}
                        className={`px-3 py-1 rounded-full font-sans text-[11px] sm:text-xs font-bold uppercase tracking-wider transition-all ${period === '7d' ? 'bg-brutal-black text-off-white shadow-sm' : 'text-brutal-black/50 hover:text-brutal-black'}`}
                    >
                        {t.coaching.sevenDays}
                    </button>
                </div>
            </div>

            {/* Translation in progress indicator */}
            {isTranslating && (
                <div className="flex items-center justify-center gap-2 py-2 px-4 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-2xl text-xs font-sans font-bold shadow-xs animate-in fade-in">
                    <RefreshCw size={13} className="animate-spin text-emerald-600" />
                    <span>{t.coaching.translatingAnalysis}</span>
                </div>
            )}

            {/* Error Banner */}
            {error && (
                <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-rose-800 text-xs font-sans flex items-start gap-2 animate-in fade-in">
                    <AlertTriangle size={16} className="mt-0.5 shrink-0 text-rose-600" />
                    <div className="flex-1">
                        <span className="font-bold block mb-0.5">{t.coaching.errorTitle}</span>
                        <span>{error}</span>
                    </div>
                </div>
            )}

            {/* Auth Required Banner for Guest Mode */}
            {!isAuthenticated && (
                <div className="p-5 bg-gradient-to-r from-indigo-50 to-purple-50 border-2 border-indigo-200/80 rounded-3xl flex flex-col gap-3 shadow-sm animate-in fade-in">
                    <div className="flex items-center gap-2">
                        <Lock size={18} className="text-indigo-600" />
                        <h3 className="font-sans font-bold text-sm text-indigo-950 uppercase tracking-wider">
                            {t.coaching.loginRequired}
                        </h3>
                    </div>
                    <p className="font-sans text-xs text-indigo-900/80 leading-relaxed">
                        {t.coaching.loginPrompt}
                    </p>
                    <button
                        onClick={handleGoogleLogin}
                        className="py-3 px-4 bg-brutal-black hover:bg-black text-off-white font-sans text-xs font-bold uppercase tracking-wider rounded-2xl shadow-md flex items-center justify-center gap-2 transition active:scale-98"
                    >
                        <LogIn size={15} />
                        <span>{t.coaching.loginButton}</span>
                    </button>
                </div>
            )}

            {/* Macro Adherence Telemetry HUD (MacroFactor inspired) */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {/* 1. Calories */}
                <div className="p-3.5 bg-white border-2 border-brutal-black/15 rounded-2xl flex flex-col gap-1 shadow-xs">
                    <span className="font-sans text-[10px] uppercase tracking-wider font-bold text-brutal-black/50">
                        {period === '7d' ? t.coaching.hudAvgDaily : t.coaching.hudCalories}
                    </span>
                    <div className="flex items-baseline gap-1">
                        <span className="font-data text-xl font-black text-brutal-black">{activeData.kcal}</span>
                        <span className="font-sans text-[11px] text-brutal-black/40">/ {activeData.targetKcal}</span>
                    </div>
                    <div className="flex items-center gap-1 mt-0.5">
                        <span className={`text-[9px] font-sans font-bold uppercase px-1.5 py-0.5 rounded ${
                            isKcalOnTrack
                                ? 'bg-emerald-100 text-emerald-800'
                                : kcalDelta > 0
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-blue-100 text-blue-800'
                        }`}>
                            {isKcalOnTrack ? `✓ ${t.coaching.deltaOnTrack}` : `${kcalDelta > 0 ? '+' : ''}${kcalDelta} kcal`}
                        </span>
                    </div>
                </div>

                {/* 2. Protein */}
                <div className="p-3.5 bg-white border-2 border-brutal-black/15 rounded-2xl flex flex-col gap-1 shadow-xs">
                    <span className="font-sans text-[10px] uppercase tracking-wider font-bold text-brutal-black/50">
                        {t.coaching.hudProtein}
                    </span>
                    <div className="flex items-baseline gap-1">
                        <span className="font-data text-xl font-black text-brutal-black">{activeData.protein}g</span>
                        <span className="font-sans text-[11px] text-brutal-black/40">/ {activeData.targetProtein}g</span>
                    </div>
                    <div className="flex items-center gap-1 mt-0.5">
                        <span className={`text-[9px] font-sans font-bold uppercase px-1.5 py-0.5 rounded ${
                            isProteinOnTrack ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                        }`}>
                            {proteinDelta >= 0 ? `+${proteinDelta}g (${Math.round((activeData.protein / Math.max(1, activeData.targetProtein)) * 100)}%)` : `${proteinDelta}g`}
                        </span>
                    </div>
                </div>

                {/* 3. Secondary Macros: Carbs & Fat */}
                <div className="p-3.5 bg-white border-2 border-brutal-black/15 rounded-2xl flex flex-col gap-1 shadow-xs">
                    <span className="font-sans text-[10px] uppercase tracking-wider font-bold text-brutal-black/50">
                        {t.coaching.hudCarbsFat}
                    </span>
                    <div className="flex flex-col">
                        <span className="font-sans text-xs font-bold text-brutal-black">
                            {activeData.carbs}g <span className="text-[10px] text-brutal-black/40 font-normal">S</span> &middot; {activeData.fat}g <span className="text-[10px] text-brutal-black/40 font-normal">T</span>
                        </span>
                        <span className="font-sans text-[10px] text-brutal-black/40">
                            {t.macro.target}: {activeData.targetCarbs}g / {activeData.targetFat}g
                        </span>
                    </div>
                </div>

                {/* 4. Telemetry: Protein Pulses (MPS) or 7-Day Adherence */}
                <div className="p-3.5 bg-white border-2 border-brutal-black/15 rounded-2xl flex flex-col gap-1 shadow-xs">
                    <span className="font-sans text-[10px] uppercase tracking-wider font-bold text-brutal-black/50">
                        {period === '7d' ? t.coaching.hudAdherence : t.coaching.hudPulses}
                    </span>
                    <div className="flex items-baseline gap-1">
                        <span className="font-data text-xl font-black text-brutal-black">
                            {period === '7d' ? `${weeklyData.adherenceRate}%` : `${activeData.proteinPulses}x`}
                        </span>
                    </div>
                    <span className="text-[10px] font-sans text-brutal-black/50 truncate">
                        {period === '7d'
                            ? `${weeklyData.totalMeals} ${t.coaching.sevenDaysMeals}`
                            : `${activeData.log.length} ${t.coaching.mealsLogged}`}
                    </span>
                </div>
            </div>

            {/* Hero Card: Single Unified Action Hub */}
            <div className="brutal-card p-6 bg-black text-off-white border-2 border-brutal-black rounded-3xl shadow-xl flex flex-col gap-4 relative overflow-hidden">
                <div className="absolute top-0 right-0 w-44 h-44 bg-emerald-500/15 rounded-full blur-3xl pointer-events-none" />

                {/* Scope & Interactive Day Mode Pill */}
                <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                        <div className="p-2 bg-emerald-600/30 rounded-xl text-emerald-400 border border-emerald-500/30">
                            <BrainCircuit size={18} className={loading || isTranslating ? "animate-spin" : "animate-pulse"} />
                        </div>
                        <div>
                            <span className="font-sans text-[9px] uppercase tracking-[0.25em] opacity-60 font-bold block">
                                {t.coaching.bannerTag}
                            </span>
                            <span className="font-sans text-xs opacity-80 font-semibold">
                                {period === 'yesterday'
                                    ? `${t.coaching.yesterday} &middot; ${activeData.log.length} ${t.coaching.yesterdayMeals}`
                                    : period === 'today'
                                    ? `${t.coaching.today} &middot; ${(dailyLog || []).length} ${t.coaching.mealsLogged}`
                                    : `${weeklyData.daysCount} dní &middot; ${weeklyData.totalMeals} ${t.coaching.sevenDaysMeals}`}
                            </span>
                        </div>
                    </div>

                    {/* Interactive Workout / Rest Day Toggle Button */}
                    <div className="flex items-center gap-2">
                        {period === '7d' ? (
                            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-sans font-bold uppercase tracking-wider bg-white/10 text-white border border-white/20 shadow-xs">
                                <Flame size={13} className="text-amber-400 fill-amber-400" />
                                <span>{t.coaching.gymDaysRatio.replace('{gym}', weeklyData.gymDays.toString()).replace('{rest}', weeklyData.restDays.toString())}</span>
                                {weeklyData.smartwatchBurn ? (
                                    <span className="bg-amber-400/20 text-amber-300 px-1.5 py-0.5 rounded text-[9px] ml-1">
                                        🔥 {weeklyData.smartwatchBurn} kcal
                                    </span>
                                ) : null}
                            </div>
                        ) : (
                            <button
                                onClick={handleModeToggle}
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-sans font-bold uppercase tracking-wider transition-all shadow-sm active:scale-95 cursor-pointer border ${
                                    activeData.isExercise
                                        ? 'bg-signal-red text-white border-red-500 shadow-[0_0_12px_rgba(255,51,51,0.5)] animate-pulse'
                                        : 'bg-white/10 text-white/90 hover:bg-white/20 border-white/20'
                                }`}
                                title={activeData.isExercise ? t.coaching.clickToSwitchToRest : t.coaching.clickToSwitchToGym}
                            >
                                <Flame size={13} className={activeData.isExercise ? 'fill-white' : 'text-amber-400'} />
                                <span>{activeData.isExercise ? t.coaching.activityModeGymActive : t.coaching.activityModeRestActive}</span>
                                <span className="text-[8px] opacity-60 ml-0.5 hidden sm:inline">({t.macro.clickToToggle})</span>
                            </button>
                        )}

                        {isVip ? (
                            <span className="inline-flex items-center gap-1 bg-amber-400/20 text-amber-300 border border-amber-400/40 px-2.5 py-1 rounded-full text-[9px] font-bold uppercase tracking-wider">
                                <Crown size={11} className="text-amber-400 fill-amber-400" />
                                VIP
                            </span>
                        ) : hasUsedDailyLimit ? (
                            <span className="text-[9px] font-sans font-bold uppercase tracking-wider text-white/50 bg-white/10 px-2 py-1 rounded-full">
                                1/1 USED
                            </span>
                        ) : null}
                    </div>
                </div>

                {/* Result Grade & Verdict or Ready Callout */}
                {analysis ? (
                    <div className="flex flex-col gap-3.5 pt-1">
                        <div className="flex items-center justify-between bg-white/5 border border-white/10 p-4 rounded-2xl">
                            <div className="flex items-center gap-3.5">
                                <div className={`w-14 h-14 rounded-2xl flex items-center justify-center font-data text-2xl font-black border-2 shadow-lg ${getGradeStyle(analysis.grade)}`}>
                                    {analysis.grade}
                                </div>
                                <div>
                                    <span className="font-sans text-[10px] uppercase tracking-widest opacity-60 font-bold block">
                                        {t.coaching.overallScore}
                                    </span>
                                    <span className="font-data text-2xl font-bold text-white">
                                        {analysis.score} <span className="text-xs font-sans font-normal opacity-50">{t.coaching.scoreOutOf}</span>
                                    </span>
                                </div>
                            </div>
                        </div>

                        {/* Verdict Quote */}
                        <div className="p-3.5 bg-white/10 rounded-2xl border border-white/10">
                            <p className="font-sans font-semibold text-xs text-white leading-relaxed">
                                &ldquo;{analysis.verdict}&rdquo;
                            </p>
                        </div>
                    </div>
                ) : (
                    <div className="py-2">
                        <p className="text-xs text-white/70 font-sans leading-relaxed">
                            {!isAuthenticated
                                ? t.coaching.loginPrompt
                                : hasUsedDailyLimit
                                ? t.coaching.dailyLimitReached
                                : period === 'yesterday' && !activeData.hasData
                                ? t.coaching.noYesterdayData
                                : period === 'today' && !canRunToday
                                ? t.coaching.minMealsRequired.replace('{count}', (dailyLog || []).length.toString())
                                : t.coaching.emptyDescription}
                        </p>
                    </div>
                )}

                {/* Action Button */}
                <div className="pt-1 flex flex-col gap-2">
                    {!isAuthenticated ? (
                        <button
                            onClick={handleGoogleLogin}
                            className="w-full py-3.5 px-4 bg-white hover:bg-white/90 text-brutal-black rounded-2xl font-sans text-xs font-bold uppercase tracking-wider transition-all active:scale-98 shadow-md flex items-center justify-center gap-2"
                        >
                            <LogIn size={15} />
                            <span>{t.coaching.loginButton}</span>
                        </button>
                    ) : (
                        <button
                            onClick={runAnalysis}
                            disabled={loading || !canRunAudit}
                            className={`w-full py-3.5 px-4 rounded-2xl font-sans text-xs font-bold uppercase tracking-wider transition-all active:scale-98 shadow-md flex items-center justify-center gap-2 ${
                                !canRunAudit
                                    ? 'bg-white/10 text-white/40 cursor-not-allowed border border-white/10'
                                    : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                            }`}
                        >
                            {loading ? (
                                <>
                                    <RefreshCw size={15} className="animate-spin" />
                                    <span>{t.coaching.analyzingButton}</span>
                                </>
                            ) : hasUsedDailyLimit ? (
                                <>
                                    <Lock size={15} className="text-amber-400" />
                                    <span>{t.coaching.dailyLimitReached}</span>
                                </>
                            ) : !canRunPeriodData ? (
                                <>
                                    <Lock size={15} className="text-amber-400" />
                                    <span>
                                        {period === 'today'
                                            ? t.coaching.minMealsRequired.replace('{count}', (dailyLog || []).length.toString())
                                            : t.coaching.noYesterdayData}
                                    </span>
                                </>
                            ) : analysis ? (
                                <>
                                    <RefreshCw size={15} />
                                    <span>{t.coaching.recalculateButton}</span>
                                </>
                            ) : (
                                <>
                                    <Zap size={15} className="text-amber-400 fill-amber-400" />
                                    <span>{t.coaching.runButton}</span>
                                </>
                            )}
                        </button>
                    )}

                    {isAuthenticated && period === 'today' && !canRunToday && !hasUsedDailyLimit && (
                        <span className="text-[10px] text-amber-300/80 font-sans text-center">
                            ⚡ {t.coaching.minMealsRequired.replace('{count}', (dailyLog || []).length.toString())}
                        </span>
                    )}
                </div>
            </div>

            {/* Loading State Spinner */}
            {loading && !analysis && (
                <div className="flex flex-col gap-3 py-6 items-center justify-center text-center opacity-75 animate-in fade-in">
                    <div className="w-10 h-10 rounded-full border-3 border-emerald-200 border-t-emerald-600 animate-spin" />
                    <span className="font-sans text-xs font-bold uppercase tracking-widest text-brutal-black">
                        {t.coaching.loadingTitle}
                    </span>
                    <span className="text-[11px] text-brutal-black/50 font-sans">
                        {t.coaching.loadingSubtitle}
                    </span>
                </div>
            )}

            {/* Detailed Structured Analysis Cards */}
            {analysis && (
                <div className="flex flex-col gap-4 animate-in fade-in duration-300">
                    {/* Macro Integrity & Nutrient Timing Cards */}
                    <div className="grid grid-cols-1 gap-3">
                        {/* 1. Macro Integrity */}
                        <div className="brutal-card p-4 bg-white border-2 border-brutal-black/20 rounded-2xl flex flex-col gap-2 shadow-xs">
                            <div className="flex items-center justify-between">
                                <span className="font-sans text-xs font-bold uppercase tracking-wider text-brutal-black flex items-center gap-1.5">
                                    <Activity size={14} className="text-emerald-600" />
                                    {t.coaching.macroIntegrityTitle}
                                </span>
                                {getStatusBadge(analysis.macroIntegrity.status)}
                            </div>
                            <p className="text-xs text-brutal-black/80 font-sans leading-relaxed">
                                {analysis.macroIntegrity.comment}
                            </p>
                        </div>

                        {/* 2. Nutrient Timing & Recovery */}
                        <div className="brutal-card p-4 bg-white border-2 border-brutal-black/20 rounded-2xl flex flex-col gap-2 shadow-xs">
                            <div className="flex items-center justify-between">
                                <span className="font-sans text-xs font-bold uppercase tracking-wider text-brutal-black flex items-center gap-1.5">
                                    <Zap size={14} className="text-amber-500" />
                                    {t.coaching.nutrientTimingTitle}
                                </span>
                                {getStatusBadge(analysis.nutrientTiming.status)}
                            </div>
                            <p className="text-xs text-brutal-black/80 font-sans leading-relaxed">
                                {analysis.nutrientTiming.comment}
                            </p>
                        </div>
                    </div>

                    {/* Metabolic Leaks Section */}
                    {analysis.metabolicLeaks && analysis.metabolicLeaks.length > 0 && (
                        <div className="flex flex-col gap-2.5">
                            <div className="flex items-center gap-1.5 px-1">
                                <AlertTriangle size={14} className="text-rose-500" />
                                <h3 className="font-sans text-[11px] uppercase tracking-[0.2em] font-bold opacity-60">
                                    {t.coaching.metabolicLeaksTitle}
                                </h3>
                            </div>

                            <div className="flex flex-col gap-2">
                                {analysis.metabolicLeaks.map((leak, idx) => (
                                    <div key={idx} className="p-3.5 bg-rose-50/70 border border-rose-200/80 rounded-2xl flex flex-col gap-1">
                                        <div className="flex items-center justify-between">
                                            <span className="font-sans font-bold text-xs text-rose-900 flex items-center gap-1.5">
                                                <span className="w-1.5 h-1.5 rounded-full bg-rose-500 inline-block" />
                                                {leak.title}
                                            </span>
                                            <span className={`text-[8px] font-sans font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${
                                                leak.severity === 'high' ? 'bg-rose-600 text-white' : 'bg-rose-200 text-rose-800'
                                            }`}>
                                                {leak.severity === 'high' ? t.coaching.highPriority : t.coaching.mediumPriority}
                                            </span>
                                        </div>
                                        <p className="text-[11px] text-rose-800/80 font-sans leading-relaxed">
                                            {leak.description}
                                        </p>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Tactical Directives */}
                    {analysis.directives && analysis.directives.length > 0 && (
                        <div className="flex flex-col gap-2.5 pt-1">
                            <div className="flex items-center justify-between px-1">
                                <div className="flex items-center gap-1.5">
                                    <CheckCircle2 size={14} className="text-emerald-600" />
                                    <h3 className="font-sans text-[11px] uppercase tracking-[0.2em] font-bold opacity-60">
                                        {period === 'yesterday'
                                            ? t.coaching.directivesTitleYesterday
                                            : period === 'today'
                                            ? t.coaching.directivesTitle
                                            : t.coaching.directivesTitleWeekly}
                                    </h3>
                                </div>
                                <button
                                    onClick={() => handleCopyDirective(analysis.directives.map((d, i) => `${i + 1}. ${d}`).join('\n'), -1)}
                                    className="text-[10px] font-sans font-bold text-brutal-black/60 hover:text-brutal-black flex items-center gap-1 px-2 py-0.5 rounded-md hover:bg-black/5 transition"
                                >
                                    {copiedIndex === -1 ? <Check size={11} className="text-emerald-600" /> : <Copy size={11} />}
                                    <span>{copiedIndex === -1 ? 'Zkopírováno' : 'Kopírovat vše'}</span>
                                </button>
                            </div>

                            <div className="flex flex-col gap-2">
                                {analysis.directives.map((directive, idx) => (
                                    <div
                                        key={idx}
                                        onClick={() => handleCopyDirective(directive, idx)}
                                        className="p-3.5 bg-white border-2 border-brutal-black/20 rounded-2xl flex items-start gap-3 shadow-xs hover:border-brutal-black/40 transition cursor-pointer group"
                                        title="Klepnutím zkopírovat direktivu"
                                    >
                                        <span className="w-5 h-5 rounded-full bg-brutal-black text-white font-data text-xs font-bold flex items-center justify-center shrink-0 mt-0.5 group-hover:bg-emerald-600 transition">
                                            {idx + 1}
                                        </span>
                                        <p className="text-xs font-sans font-semibold text-brutal-black leading-snug flex-1">
                                            {directive}
                                        </p>
                                        <div className="opacity-0 group-hover:opacity-100 transition shrink-0 text-brutal-black/40 pt-0.5">
                                            {copiedIndex === idx ? <Check size={13} className="text-emerald-600" /> : <Copy size={13} />}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default CoachingView;
