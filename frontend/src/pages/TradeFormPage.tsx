import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconInfoCircle,
  IconPlus,
  IconTrash,
  IconUpload,
  IconX,
} from '@tabler/icons-react'
import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Checkbox,
  CloseButton,
  Divider,
  FileButton,
  Grid,
  Group,
  Image,
  Input,
  MultiSelect,
  NumberInput,
  SegmentedControl,
  Select,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core'
import { DateTimePicker } from '@mantine/dates'
import { useForm } from '@mantine/form'
import dayjs from 'dayjs'
import { DIRECTION_COLOR } from '@/components/journal/format'
import { AssetModal } from '@/components/settings/AssetModal'
import { EmotionModal } from '@/components/settings/EmotionModal'
import { notifyError, notifySuccess } from '@/components/settings/notify'
import { TagModal } from '@/components/settings/TagModal'
import { EMOTION_PRESETS } from '@/data/emotionPresets'
import { SUPPORTED_LANGUAGES } from '@/i18n'
import {
  executionTotals,
  isPositiveNumber,
  isValidScreenshot,
} from '@/components/trade-form/execution'
import type { ExecutionRow } from '@/components/trade-form/execution'
import { useFetch } from '@/hooks/useFetch'
import { preferencesApi } from '@/services/preferences'
import { assetsApi, emotionsApi, tagsApi } from '@/services/referenceData'
import { tradesApi } from '@/services/trades'
import { ASSET_CATEGORIES, CATEGORY_I18N_KEYS, EMOTION_CATEGORIES } from '@/types/referenceData'
import type { Asset, Emotion, EmotionSeverity, Tag } from '@/types/referenceData'
import type { ChartTimeframe } from '@/types/preferences'
import type {
  AccountType,
  ActivityType,
  TradeDirection,
  TradeInput,
  TradeScreenshot,
} from '@/types/trade'
import { TIMEFRAME_UNITS, formatTimeframe, sortTimeframes } from '@/utils/timeframes'
import classes from './TradeFormPage.module.css'

// Severity colours per docs/DESIGN_SYSTEM.md (red reserved for P&L, but allowed
// here for the "Bad" emotion semantics as on the detail view).
const SEVERITY_COLOR: Record<EmotionSeverity, string> = {
  Good: 'green',
  Warning: 'orange',
  Bad: 'red',
}

const ACCOUNT_TYPES: readonly AccountType[] = ['test', 'demo', 'live']

// Map legacy uppercase units onto the canonical lowercase ones (issue #263) so
// a trade fetched before the backend migration ran still resolves to a Select
// option when edited.
function normalizeTimeframeUnit(unit: string | null): string | null {
  return unit === null ? null : unit.toLowerCase()
}

interface TradeFormValues {
  asset_id: string | null
  account_type: AccountType
  direction: TradeDirection | null
  stop_loss: number | string
  risk_per_trade: number | string
  entries: ExecutionRow[]
  exits: ExecutionRow[]
  tag_ids: string[]
  emotion_ids: string[]
  timeframe_unit: string | null
  timeframe_value: number | string
  notes: string
  missed_opportunity: boolean
}

/**
 * A screenshot staged client-side before upload. Each carries its own object
 * URL (created once on staging, revoked on removal/unmount) plus the required
 * timeframe and optional label entered in the form.
 */
interface StagedScreenshot {
  file: File
  url: string
  timeframe_unit: string | null
  timeframe_value: number | string
  label: string
  error: string | null
}

function emptyRow(): ExecutionRow {
  return { date: dayjs().toISOString(), price: '', quantity: '' }
}

/** Coerce a NumberInput value (number or empty string) to a number or null. */
function toNumberOrNull(value: number | string): number | null {
  if (value === '' || value === null) {
    return null
  }
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * Add / edit form for a trade — the journal's most complex view.
 * Routes: /journal/new (create) and /journal/:id/edit (edit).
 */
export function TradeFormPage() {
  const { t, i18n } = useTranslation()
  const { id } = useParams<{ id?: string }>()
  const navigate = useNavigate()
  const isEdit = id !== undefined
  const tradeId = Number(id)

  const assets = useFetch(assetsApi.list)
  const tags = useFetch(tagsApi.list)
  const emotions = useFetch(emotionsApi.grouped)
  const preferences = useFetch(preferencesApi.get)
  const tradeFetch = useFetch(
    useCallback(
      (signal: AbortSignal) =>
        isEdit ? tradesApi.get(tradeId, signal) : Promise.resolve(null),
      [isEdit, tradeId],
    ),
  )

  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  // Inline creation modals for reference data, opened from the "+" buttons
  // beside each selector. They reuse the Settings creation modals (#55).
  const [assetModalOpen, setAssetModalOpen] = useState(false)
  const [tagModalOpen, setTagModalOpen] = useState(false)
  const [emotionModalOpen, setEmotionModalOpen] = useState(false)
  // In-flight flag for the trade-form starter-set import nudge (#149).
  const [emotionsImporting, setEmotionsImporting] = useState(false)
  // Screenshots staged client-side with their timeframe + label; uploaded
  // after the trade is saved. On edit, existing screenshots are shown and may
  // be marked for deletion (applied on submit) — their metadata is read-only.
  const [staged, setStaged] = useState<StagedScreenshot[]>([])
  const [existingScreenshots, setExistingScreenshots] = useState<TradeScreenshot[]>([])
  const [removedScreenshotIds, setRemovedScreenshotIds] = useState<number[]>([])
  // Surface per-screenshot timeframe errors only after a submit attempt.
  const [showScreenshotErrors, setShowScreenshotErrors] = useState(false)
  // Summary of a partial screenshot upload/delete failure on the last submit.
  const [screenshotError, setScreenshotError] = useState<string | null>(null)
  // Prefill the form from the loaded trade exactly once (edit mode). A ref
  // avoids re-triggering the effect and keeps user edits from being clobbered.
  const prefilled = useRef(false)
  // Stored default risk per trade (issue #62), used to prefill the field on
  // create and to drive the inline "Save as default" affordance. Updated
  // locally after a successful save so later comparisons use the new default.
  const [defaultRisk, setDefaultRisk] = useState<number | null>(null)
  // Show "Saved ✓" briefly after persisting a new default, then revert.
  const [riskSaved, setRiskSaved] = useState(false)
  // Record the stored default exactly once, when preferences first load.
  const defaultRiskInit = useRef(false)
  const riskSavedTimer = useRef<number | null>(null)
  // Stored default entry timeframe (issue #238) — mirrors the risk "Save as
  // default" pattern. Updated locally after a successful save.
  const [defaultEntryTf, setDefaultEntryTf] = useState<ChartTimeframe | null>(null)
  const [entryTfSaved, setEntryTfSaved] = useState(false)
  const defaultEntryTfInit = useRef(false)
  const entryTfSavedTimer = useRef<number | null>(null)
  // Chart timeframes state for this trade (prefilled from prefs or trade data).
  const [chartTimeframes, setChartTimeframes] = useState<ChartTimeframe[]>([])
  const [addTfValue, setAddTfValue] = useState<number | string>('')
  const [addTfUnit, setAddTfUnit] = useState<string | null>(null)
  const chartTfInit = useRef(false)
  // Id of the trade created by an earlier submit in this session. A retry after
  // a partial screenshot failure must update it, never create a duplicate.
  const savedTradeIdRef = useRef<number | null>(null)

  const form = useForm<TradeFormValues>({
    initialValues: {
      asset_id: null,
      account_type: 'live',
      direction: null,
      stop_loss: '',
      risk_per_trade: '',
      entries: [emptyRow()],
      exits: [],
      tag_ids: [],
      emotion_ids: [],
      timeframe_unit: null,
      timeframe_value: '',
      notes: '',
      missed_opportunity: false,
    },
    validate: {
      asset_id: (value) => (value ? null : t('trade.form.validation.asset_required')),
      direction: (value) => (value ? null : t('trade.form.validation.direction_required')),
      entries: {
        date: (value) => (value ? null : t('trade.form.validation.date_required')),
        price: (value) =>
          isPositiveNumber(value) ? null : t('trade.form.validation.price_positive'),
        quantity: (value) =>
          isPositiveNumber(value) ? null : t('trade.form.validation.quantity_positive'),
      },
      exits: {
        date: (value) => (value ? null : t('trade.form.validation.date_required')),
        price: (value) =>
          isPositiveNumber(value) ? null : t('trade.form.validation.price_positive'),
        quantity: (value) =>
          isPositiveNumber(value) ? null : t('trade.form.validation.quantity_positive'),
      },
      stop_loss: (value) =>
        isPositiveNumber(value) ? null : t('trade.form.validation.stop_loss_required'),
      risk_per_trade: (value) => {
        if (value === '') return null
        const parsed = Number(value)
        return parsed > 0 && parsed <= 100 ? null : t('trade.form.validation.risk_range')
      },
      timeframe_value: (value, values) =>
        values.timeframe_unit && !isPositiveNumber(value)
          ? t('trade.form.validation.timeframe_value_required')
          : null,
      timeframe_unit: (value, values) => {
        const hasValue = values.timeframe_value !== '' && values.timeframe_value !== null
        return hasValue && !value ? t('trade.form.validation.timeframe_unit_required') : null
      },
    },
  })

  // --- Derived: direction-driven types, totals, gating ---
  const direction = form.values.direction
  const entryType: ActivityType = direction === 'Short' ? 'Sell' : 'Buy'
  const exitType: ActivityType = direction === 'Short' ? 'Buy' : 'Sell'
  const hasEntry = form.values.entries.some((row) => isPositiveNumber(row.quantity))
  const entryTotals = executionTotals(form.values.entries)
  const exitTotals = executionTotals(form.values.exits)
  const exitExceedsEntry = exitTotals.quantity > entryTotals.quantity

  // --- Risk "Save as default" affordance (issue #62) ---
  const riskNumber = Number(form.values.risk_per_trade)
  const riskIsValid =
    form.values.risk_per_trade !== '' &&
    Number.isFinite(riskNumber) &&
    riskNumber > 0 &&
    riskNumber <= 100
  const riskMatchesDefault = defaultRisk !== null && riskIsValid && riskNumber === defaultRisk
  const riskDiffersFromDefault = defaultRisk !== null && riskIsValid && riskNumber !== defaultRisk

  // --- Entry timeframe "Save as default" affordance (issue #238) ---
  const entryTfValueRaw = form.values.timeframe_value
  const entryTfValue = typeof entryTfValueRaw === 'number' ? entryTfValueRaw : Number(entryTfValueRaw)
  const entryTfUnit = form.values.timeframe_unit
  const entryTfIsValid =
    entryTfValueRaw !== '' &&
    Number.isFinite(entryTfValue) &&
    Number.isInteger(entryTfValue) &&
    entryTfValue > 0 &&
    entryTfUnit !== null &&
    (TIMEFRAME_UNITS as ReadonlyArray<string>).includes(entryTfUnit)

  const entryTf: ChartTimeframe | null =
    entryTfIsValid && entryTfUnit !== null
      ? { value: entryTfValue, unit: entryTfUnit }
      : null

  const entryTfMatchesDefault =
    defaultEntryTf !== null &&
    entryTf !== null &&
    entryTf.value === defaultEntryTf.value &&
    entryTf.unit === defaultEntryTf.unit

  const entryTfDiffersFromDefault = entryTfIsValid && !entryTfMatchesDefault

  // --- Chart timeframes display computations ---
  const entryTfLabel = entryTf ? formatTimeframe(entryTf) : null
  const removableChips = entryTfLabel
    ? chartTimeframes.filter((tf) => formatTimeframe(tf) !== entryTfLabel)
    : chartTimeframes
  const allDisplayed = sortTimeframes(entryTf ? [entryTf, ...removableChips] : removableChips)
  const warnThreshold = preferences.data?.chart_timeframes_warning_threshold ?? 8
  const overThreshold = allDisplayed.length > warnThreshold

  const handleSaveDefaultRisk = async () => {
    if (!riskDiffersFromDefault) {
      return
    }
    try {
      const updated = await preferencesApi.update({ risk_per_trade_default: riskNumber })
      setDefaultRisk(updated.risk_per_trade_default)
      setRiskSaved(true)
      if (riskSavedTimer.current !== null) {
        window.clearTimeout(riskSavedTimer.current)
      }
      riskSavedTimer.current = window.setTimeout(() => setRiskSaved(false), 2000)
    } catch (cause) {
      // Non-destructive: leave the field and the "Save as default" link in
      // place so the user can retry. Surface the failure like other API errors.
      const message =
        cause instanceof Error ? cause.message : t('trade.form.notify.save_error')
      notifyError(message)
    }
  }

  const handleSaveDefaultEntryTf = async () => {
    if (!entryTfIsValid || entryTfMatchesDefault || entryTfUnit === null) {
      return
    }
    try {
      const updated = await preferencesApi.update({
        entry_timeframe_unit_default: entryTfUnit,
        entry_timeframe_value_default: entryTfValue,
      })
      const newDefault =
        updated.entry_timeframe_unit_default !== null &&
        updated.entry_timeframe_value_default !== null
          ? {
              unit: updated.entry_timeframe_unit_default,
              value: updated.entry_timeframe_value_default,
            }
          : null
      setDefaultEntryTf(newDefault)
      setEntryTfSaved(true)
      if (entryTfSavedTimer.current !== null) {
        window.clearTimeout(entryTfSavedTimer.current)
      }
      entryTfSavedTimer.current = window.setTimeout(() => setEntryTfSaved(false), 2000)
    } catch (cause) {
      const message =
        cause instanceof Error ? cause.message : t('trade.form.notify.save_error')
      notifyError(message)
    }
  }

  const handleAddChartTf = () => {
    const value = addTfValue === '' ? null : Number(addTfValue)
    if (value === null || !Number.isInteger(value) || value <= 0 || addTfUnit === null) {
      return
    }
    const next: ChartTimeframe = { value, unit: addTfUnit }
    const label = formatTimeframe(next)
    if (chartTimeframes.some((tf) => formatTimeframe(tf) === label)) {
      return
    }
    if (entryTfLabel !== null && label === entryTfLabel) {
      return
    }
    setChartTimeframes((current) => sortTimeframes([...current, next]))
    setAddTfValue('')
  }

  const handleRemoveChartTf = (timeframe: ChartTimeframe) => {
    const label = formatTimeframe(timeframe)
    setChartTimeframes((current) => current.filter((tf) => formatTimeframe(tf) !== label))
  }

  // --- Screenshot object URLs: created on staging, revoked on removal. A ref
  // mirrors the staged list so the unmount cleanup revokes whatever remains. ---
  const stagedRef = useRef<StagedScreenshot[]>([])
  useEffect(() => {
    stagedRef.current = staged
  }, [staged])
  useEffect(
    () => () => {
      stagedRef.current.forEach((shot) => URL.revokeObjectURL(shot.url))
    },
    [],
  )

  // --- Reference data, shaped for the selectors ---
  const assetOptions = useMemo(
    () =>
      ASSET_CATEGORIES.map((category) => ({
        group: category,
        items: (assets.data ?? [])
          .filter((asset) => asset.is_active && asset.category === category)
          .map((asset) => ({
            value: String(asset.id),
            label: asset.currency ? `${asset.name} (${asset.currency})` : asset.name,
          })),
      })).filter((group) => group.items.length > 0),
    [assets.data],
  )

  const tagOptions = useMemo(
    () =>
      (tags.data ?? [])
        .filter((tag) => tag.is_active)
        .map((tag) => ({ value: String(tag.id), label: tag.name })),
    [tags.data],
  )

  const emotionOptions = useMemo(
    () =>
      EMOTION_CATEGORIES.map((category) => ({
        group: t(CATEGORY_I18N_KEYS[category]),
        items: (emotions.data?.[category] ?? []).map((emotion) => ({
          value: String(emotion.id),
          label: emotion.name,
        })),
      })).filter((group) => group.items.length > 0),
    [emotions.data, t],
  )

  const emotionById = useMemo(() => {
    const map = new Map<string, Emotion>()
    for (const list of Object.values(emotions.data ?? {})) {
      for (const emotion of list) {
        map.set(String(emotion.id), emotion)
      }
    }
    return map
  }, [emotions.data])

  // --- Prefill the form from the existing trade (edit mode) ---
  useEffect(() => {
    if (!isEdit || prefilled.current || !tradeFetch.data) {
      return
    }
    const trade = tradeFetch.data
    const sorted = [...trade.activities].sort(
      (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
    )
    const toRow = (activity: (typeof sorted)[number]): ExecutionRow => ({
      date: activity.date,
      price: activity.price,
      quantity: activity.quantity,
    })
    const entries = sorted.filter((a) => a.is_entry).map(toRow)
    const exits = sorted.filter((a) => !a.is_entry).map(toRow)
    form.setValues({
      asset_id: trade.asset_id !== null ? String(trade.asset_id) : null,
      account_type: trade.account_type,
      direction: trade.direction,
      stop_loss: trade.stop_loss ?? '',
      risk_per_trade: trade.risk_per_trade ?? '',
      entries: entries.length > 0 ? entries : [emptyRow()],
      exits,
      tag_ids: trade.tags.map((tag) => String(tag.id)),
      emotion_ids: trade.emotions.map((emotion) => String(emotion.id)),
      timeframe_unit: normalizeTimeframeUnit(trade.timeframe_unit ?? null),
      timeframe_value: trade.timeframe_value ?? '',
      notes: trade.notes ?? '',
      missed_opportunity: trade.missed_opportunity,
    })
    setExistingScreenshots(trade.screenshots)
    form.resetDirty()
    prefilled.current = true
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEdit, tradeFetch.data])

  // --- Stored default risk: record it, and prefill the field on create ---
  // In edit mode the trade carries its own risk_per_trade, so the field is
  // never overridden — only the stored default reference is recorded.
  useEffect(() => {
    if (defaultRiskInit.current || !preferences.data) {
      return
    }
    defaultRiskInit.current = true
    setDefaultRisk(preferences.data.risk_per_trade_default)
    if (!isEdit) {
      form.setFieldValue('risk_per_trade', preferences.data.risk_per_trade_default)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEdit, preferences.data])

  // --- Entry timeframe default: record saved default, prefill on create ---
  useEffect(() => {
    if (defaultEntryTfInit.current || !preferences.data) {
      return
    }
    defaultEntryTfInit.current = true
    const { entry_timeframe_unit_default: unit, entry_timeframe_value_default: value } =
      preferences.data
    setDefaultEntryTf(unit != null && value != null ? { unit, value } : null)
    if (!isEdit && unit != null && value != null) {
      form.setFieldValue('timeframe_unit', unit)
      form.setFieldValue('timeframe_value', value)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEdit, preferences.data])

  // --- Chart timeframes: initialize from trade override (edit) or prefs default ---
  useEffect(() => {
    if (chartTfInit.current || !preferences.data) {
      return
    }
    if (isEdit && !tradeFetch.data) {
      return
    }
    chartTfInit.current = true
    const tradeSpecific = isEdit ? (tradeFetch.data?.chart_timeframes ?? null) : null
    const source = tradeSpecific ?? preferences.data.chart_timeframes_default ?? []
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setChartTimeframes(sortTimeframes(source))
  }, [isEdit, preferences.data, tradeFetch.data])

  // Clear the "Saved ✓" timer on unmount.
  useEffect(
    () => () => {
      if (riskSavedTimer.current !== null) {
        window.clearTimeout(riskSavedTimer.current)
      }
    },
    [],
  )

  // Clear the entry-tf "Saved ✓" timer on unmount.
  useEffect(
    () => () => {
      if (entryTfSavedTimer.current !== null) {
        window.clearTimeout(entryTfSavedTimer.current)
      }
    },
    [],
  )

  // --- Screenshot staging handlers ---
  const handleAddFiles = (files: File[]) => {
    const valid = files.filter(isValidScreenshot)
    if (valid.length < files.length) {
      notifyError(t('trade.form.screenshots.invalid_file'))
    }
    if (valid.length > 0) {
      setStaged((current) => [
        ...current,
        ...valid.map((file) => ({
          file,
          url: URL.createObjectURL(file),
          timeframe_unit: null,
          timeframe_value: '',
          label: '',
          error: null,
        })),
      ])
    }
  }

  const removeStagedFile = (index: number) => {
    setStaged((current) => {
      const target = current[index]
      if (target) {
        URL.revokeObjectURL(target.url)
      }
      return current.filter((_, i) => i !== index)
    })
  }

  const updateStaged = (index: number, patch: Partial<StagedScreenshot>) => {
    setStaged((current) => current.map((shot, i) => (i === index ? { ...shot, ...patch } : shot)))
  }

  const removeExistingScreenshot = (screenshotId: number) => {
    setExistingScreenshots((current) => current.filter((shot) => shot.id !== screenshotId))
    setRemovedScreenshotIds((current) => [...current, screenshotId])
  }

  // --- Inline reference-data creation: refresh the list and select the result ---
  const handleAssetCreated = (asset: Asset) => {
    setAssetModalOpen(false)
    assets.reload()
    form.setFieldValue('asset_id', String(asset.id))
  }

  const handleTagCreated = (tag: Tag) => {
    setTagModalOpen(false)
    tags.reload()
    form.setFieldValue('tag_ids', [...form.values.tag_ids, String(tag.id)])
  }

  const handleEmotionCreated = (emotion: Emotion) => {
    setEmotionModalOpen(false)
    emotions.reload()
    form.setFieldValue('emotion_ids', [...form.values.emotion_ids, String(emotion.id)])
  }

  // Trade-form nudge (#149): import the curated starter set in the current
  // Kiroku language (no picker — the fast path), then refresh the MultiSelect.
  const handleImportStarterEmotions = async () => {
    const language =
      SUPPORTED_LANGUAGES.find((lang) => i18n.language?.startsWith(lang)) ?? 'en'
    setEmotionsImporting(true)
    try {
      const created = await emotionsApi.bulkCreate(EMOTION_PRESETS[language])
      notifySuccess(
        t('trade.form.emotions_nudge.notify_success', { count: created.length }),
      )
      emotions.reload()
    } catch {
      notifyError(t('trade.form.emotions_nudge.notify_error'))
    } finally {
      setEmotionsImporting(false)
    }
  }

  // Mantine's form.onSubmit only invokes the wrapped callback from a real
  // submit event, never during render, so reading/writing savedTradeIdRef
  // inside it is safe.
  // eslint-disable-next-line react-hooks/refs
  const handleSubmit = form.onSubmit(async (values) => {
    if (exitExceedsEntry) {
      const message = t('trade.form.validation.exit_exceeds_entry')
      setSubmitError(message)
      return
    }
    // Every staged screenshot needs a valid timeframe before it can be uploaded.
    const screenshotsInvalid = staged.some(
      (shot) => !shot.timeframe_unit || !isPositiveNumber(shot.timeframe_value),
    )
    if (screenshotsInvalid) {
      setShowScreenshotErrors(true)
      const message = t('trade.form.screenshots.timeframe_required')
      setSubmitError(message)
      notifyError(message)
      return
    }
    setSubmitError(null)
    // Clear the previous attempt's screenshot errors up front, otherwise a
    // retry keeps the old alert and per-card messages on screen for the whole
    // request and a retry that fails identically looks like nothing happened.
    setScreenshotError(null)
    setStaged((current) => current.map((shot) => ({ ...shot, error: null })))
    setSubmitting(true)

    const activities = [
      ...values.entries.map((row) => ({
        type: entryType,
        price: Number(row.price),
        quantity: Number(row.quantity),
        date: row.date,
      })),
      ...values.exits.map((row) => ({
        type: exitType,
        price: Number(row.price),
        quantity: Number(row.quantity),
        date: row.date,
      })),
    ]

    // Send null when the list equals preferences default (order-independent),
    // so the backend keeps using the live default rather than a stale copy.
    const prefsDefault = preferences.data?.chart_timeframes_default ?? []
    const sortedCurrent = sortTimeframes(chartTimeframes)
    const sortedDefault = sortTimeframes(prefsDefault)
    const chartTimeframesToSend =
      sortedCurrent.length === sortedDefault.length &&
      sortedCurrent.every((tf, i) => {
        const other = sortedDefault[i]
        return other !== undefined && tf.unit === other.unit && tf.value === other.value
      })
        ? null
        : sortedCurrent

    const payload: TradeInput = {
      asset_id: Number(values.asset_id),
      account_type: values.account_type,
      stop_loss: toNumberOrNull(values.stop_loss),
      notes: values.notes.trim() === '' ? null : values.notes.trim(),
      missed_opportunity: values.missed_opportunity,
      risk_per_trade: toNumberOrNull(values.risk_per_trade),
      timeframe_unit: values.timeframe_unit || null,
      timeframe_value: toNumberOrNull(values.timeframe_value),
      activities,
      tag_ids: values.tag_ids.map(Number),
      emotion_ids: values.emotion_ids.map(Number),
      chart_timeframes: chartTimeframesToSend,
    }

    try {
      const targetId = isEdit ? tradeId : savedTradeIdRef.current
      const saved = targetId !== null
        ? await tradesApi.update(targetId, payload)
        : await tradesApi.create(payload)
      savedTradeIdRef.current = saved.id

      // Apply screenshot changes per item so one failure never blocks the rest.
      const failedDeletions: number[] = []
      for (const screenshotId of removedScreenshotIds) {
        try {
          await tradesApi.removeScreenshot(screenshotId)
        } catch {
          failedDeletions.push(screenshotId)
        }
      }
      setRemovedScreenshotIds(failedDeletions)

      const uploaded: TradeScreenshot[] = []
      const stillStaged: StagedScreenshot[] = []
      for (const shot of staged) {
        try {
          const created = await tradesApi.uploadScreenshot(saved.id, shot.file, {
            timeframe_unit: shot.timeframe_unit as string,
            timeframe_value: Number(shot.timeframe_value),
            label: shot.label.trim() === '' ? null : shot.label.trim(),
          })
          uploaded.push(created)
          URL.revokeObjectURL(shot.url)
        } catch (cause) {
          // ApiError.message carries the API's `error` field — show it verbatim.
          const message =
            cause instanceof Error ? cause.message : t('trade.form.notify.save_error')
          stillStaged.push({ ...shot, error: message })
        }
      }
      if (uploaded.length > 0) {
        setExistingScreenshots((current) => [...current, ...uploaded])
      }
      setStaged(stillStaged)

      if (stillStaged.length > 0 || failedDeletions.length > 0) {
        // Stay on the form: the trade is saved but the failed files are only in
        // memory here. Navigating would drop them and force a full re-selection.
        const parts: string[] = []
        if (stillStaged.length > 0) {
          parts.push(
            t('trade.form.screenshots.upload_partial_error', {
              failed: stillStaged.length,
              total: staged.length,
            }),
          )
        }
        if (failedDeletions.length > 0) {
          parts.push(t('trade.form.screenshots.delete_error'))
        }
        const message = parts.join(' ')
        setScreenshotError(message)
        notifyError(message)
        return
      }

      setScreenshotError(null)
      notifySuccess(isEdit ? t('trade.form.notify.updated') : t('trade.form.notify.created'))
      navigate(`/journal/${saved.id}`)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : t('trade.form.notify.save_error')
      setSubmitError(message)
      notifyError(message)
    } finally {
      setSubmitting(false)
    }
  })

  const backTo = isEdit ? `/journal/${tradeId}` : '/journal'
  const backLink = (
    <Anchor component={Link} to={backTo} size="sm" c="dimmed">
      <Group gap="xs">
        <IconArrowLeft size={16} />
        {isEdit ? t('trade.back_to_trade') : t('trade.back_to_journal')}
      </Group>
    </Anchor>
  )

  // --- Loading / error states ---
  const referenceError = assets.error ?? tags.error ?? emotions.error
  const loading = assets.loading || tags.loading || emotions.loading || tradeFetch.loading

  if (tradeFetch.error) {
    const isNotFound =
      tradeFetch.error.toLowerCase().includes('404') ||
      tradeFetch.error.toLowerCase().includes('not found')
    return (
      <Stack gap="md" align="flex-start">
        {backLink}
        <Alert
          color="orange"
          icon={<IconAlertTriangle size={20} />}
          title={isNotFound ? t('trade.not_found_title') : t('trade.load_error')}
        >
          {isNotFound ? (
            <Text size="sm">
              {t('trade.not_found_body')}{' '}
              <Anchor component={Link} to="/journal">
                {t('trade.return_to_journal')}
              </Anchor>
            </Text>
          ) : (
            <Stack gap="sm" align="flex-start">
              <Text size="sm">{tradeFetch.error}</Text>
              <Button variant="default" size="xs" onClick={tradeFetch.reload}>
                {t('common.actions.retry')}
              </Button>
            </Stack>
          )}
        </Alert>
      </Stack>
    )
  }

  if (loading) {
    return (
      <Stack gap="md">
        <Skeleton height={32} w={200} radius="sm" />
        <Skeleton height={120} radius="sm" />
        <Skeleton height={180} radius="sm" />
        <Skeleton height={120} radius="sm" />
      </Stack>
    )
  }

  if (referenceError) {
    const reloadAll = () => {
      assets.reload()
      tags.reload()
      emotions.reload()
    }
    return (
      <Stack gap="md" align="flex-start">
        {backLink}
        <Alert
          color="orange"
          icon={<IconAlertTriangle size={20} />}
          title={t('trade.form.load_error')}
        >
          <Stack gap="sm" align="flex-start">
            <Text size="sm">{referenceError}</Text>
            <Button variant="default" size="xs" onClick={reloadAll}>
              {t('common.actions.retry')}
            </Button>
          </Stack>
        </Alert>
      </Stack>
    )
  }

  const renderExecutionRows = (field: 'entries' | 'exits', disabled: boolean) =>
    form.values[field].map((_, index) => (
      <Stack key={index} gap="xs" className={classes.execRow}>
        <DateTimePicker
          aria-label={t(`trade.form.fields.${field === 'entries' ? 'entry' : 'exit'}_date_label`)}
          placeholder={t('trade.form.fields.date_placeholder')}
          size="xs"
          valueFormat="YYYY-MM-DD HH:mm"
          disabled={disabled}
          value={form.values[field][index]?.date ? dayjs(form.values[field][index]?.date).toDate() : null}
          onChange={(value) =>
            form.setFieldValue(
              `${field}.${index}.date`,
              value ? dayjs(value).toISOString() : '',
            )
          }
          error={form.errors[`${field}.${index}.date`]}
        />
        <Group gap="xs" align="flex-start" wrap="nowrap">
          <NumberInput
            aria-label={t('trade.form.fields.quantity_label')}
            placeholder={t('trade.form.fields.quantity_placeholder')}
            size="xs"
            min={0}
            disabled={disabled}
            flex={1}
            {...form.getInputProps(`${field}.${index}.quantity`)}
          />
          <NumberInput
            aria-label={t('trade.form.fields.price_label')}
            placeholder={t('trade.form.fields.price_placeholder')}
            size="xs"
            min={0}
            step={0.0001}
            disabled={disabled}
            flex={1}
            {...form.getInputProps(`${field}.${index}.price`)}
          />
          <ActionIcon
            variant="subtle"
            color="gray"
            size="lg"
            aria-label={t('trade.form.remove_activity')}
            disabled={disabled || (field === 'entries' && form.values.entries.length <= 1)}
            onClick={() => form.removeListItem(field, index)}
          >
            <IconTrash size={16} />
          </ActionIcon>
        </Group>
      </Stack>
    ))

  const renderTotals = (totals: { quantity: number; avgPrice: number | null }) => (
    <Group justify="space-between">
      <Text size="xs" c="dimmed">
        {t('trade.form.totals.quantity')}{' '}
        <Text span ff="monospace" c={totals.quantity > 0 ? undefined : 'dimmed'}>
          {totals.quantity > 0 ? totals.quantity : '—'}
        </Text>
      </Text>
      <Text size="xs" c="dimmed">
        {t('trade.form.totals.avg_price')}{' '}
        <Text span ff="monospace" c={totals.avgPrice !== null ? undefined : 'dimmed'}>
          {totals.avgPrice !== null ? totals.avgPrice.toFixed(5) : '—'}
        </Text>
      </Text>
    </Group>
  )

  return (
    <form onSubmit={handleSubmit}>
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" wrap="wrap">
          <Stack gap="xs">
            {backLink}
            <Title order={2}>
              {isEdit ? t('trade.form.edit_title') : t('trade.form.new_title')}
            </Title>
          </Stack>
          <Group gap="xs">
            <Button variant="default" onClick={() => navigate(backTo)}>
              {t('common.actions.cancel')}
            </Button>
            <Button type="submit" loading={submitting}>
              {isEdit ? t('trade.form.save_changes') : t('trade.form.create_trade')}
            </Button>
          </Group>
        </Group>

        {submitError && (
          <Alert
            color="orange"
            icon={<IconAlertTriangle size={20} />}
            title={t('trade.form.save_error_title')}
          >
            {submitError}
          </Alert>
        )}

        <Grid gutter="md">
          {/* LEFT: Configuration */}
          <Grid.Col span={{ base: 12, sm: 5 }}>
            <Card shadow="sm" radius="md" padding="md">
              <Title order={4} mb="sm">
                {t('trade.form.sections.configuration')}
              </Title>
              <Stack gap="md">
                <Group gap="xs" align="flex-end" wrap="nowrap">
                  <Select
                    flex={1}
                    label={t('trade.form.fields.asset_label')}
                    placeholder={
                      assetOptions.length === 0
                        ? t('trade.form.fields.asset_placeholder_empty')
                        : t('trade.form.fields.asset_placeholder')
                    }
                    withAsterisk
                    searchable
                    data={assetOptions}
                    disabled={assetOptions.length === 0}
                    {...form.getInputProps('asset_id')}
                  />
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    size="lg"
                    aria-label={t('trade.form.fields.asset_add_aria')}
                    onClick={() => setAssetModalOpen(true)}
                  >
                    <IconPlus size={16} />
                  </ActionIcon>
                </Group>
                <Input.Wrapper label={t('trade.form.fields.account_type_label')} withAsterisk>
                  <SegmentedControl
                    fullWidth
                    data={ACCOUNT_TYPES.map((value) => ({
                      value,
                      label: t(`trade.account_type.${value}`),
                    }))}
                    {...form.getInputProps('account_type')}
                  />
                </Input.Wrapper>
                {/* Custom label row so the "Save as default" link sits beside
                    the label without being nested inside a <label> element.
                    Inputs keep accessible names via aria-label. */}
                <div>
                  <Group gap="xs" justify="space-between" wrap="nowrap" mb={2}>
                    <Input.Label>{t('trade.form.fields.timeframe_label')}</Input.Label>
                    {entryTfSaved ? (
                      <Text component="span" size="xs" c="green">
                        {t('trade.form.fields.timeframe_default_saved')}
                      </Text>
                    ) : entryTfMatchesDefault ? (
                      <Text component="span" size="xs" c="dimmed">
                        {t('trade.form.fields.timeframe_default_label')}
                      </Text>
                    ) : entryTfDiffersFromDefault ? (
                      <Anchor
                        component="button"
                        type="button"
                        size="xs"
                        onClick={() => void handleSaveDefaultEntryTf()}
                      >
                        {t('trade.form.fields.timeframe_save_as_default')}
                      </Anchor>
                    ) : null}
                  </Group>
                  <Grid gutter="xs">
                    <Grid.Col span={6}>
                      <NumberInput
                        aria-label={t('trade.form.fields.timeframe_value_label')}
                        placeholder={t('trade.form.fields.timeframe_value_placeholder')}
                        min={0}
                        allowDecimal={false}
                        {...form.getInputProps('timeframe_value')}
                      />
                    </Grid.Col>
                    <Grid.Col span={6}>
                      <Select
                        aria-label={t('trade.form.fields.timeframe_unit_label')}
                        placeholder={t('trade.form.fields.timeframe_unit_placeholder')}
                        clearable
                        data={TIMEFRAME_UNITS.map((unit) => ({
                          value: unit,
                          label: t(`trade.form.timeframe_units.${unit}`),
                        }))}
                        {...form.getInputProps('timeframe_unit')}
                      />
                    </Grid.Col>
                  </Grid>
                </div>
                {/* Chart Timeframes selector (issue #238): prefilled from prefs,
                    overridable per trade; entry tf shown as locked chip. */}
                <Stack gap="xs">
                  <Input.Label>{t('trade.form.fields.chart_timeframes_label')}</Input.Label>
                  <Group gap="xs" align="flex-end" wrap="nowrap">
                    <NumberInput
                      aria-label={t('trade.form.fields.chart_timeframes_placeholder')}
                      placeholder={t('trade.form.fields.chart_timeframes_placeholder')}
                      min={1}
                      allowDecimal={false}
                      value={addTfValue}
                      onChange={setAddTfValue}
                      flex={1}
                    />
                    <Select
                      aria-label={t('trade.form.fields.timeframe_unit_label')}
                      placeholder={t('trade.form.fields.timeframe_unit_placeholder')}
                      data={TIMEFRAME_UNITS.map((unit) => ({
                        value: unit,
                        label: t(`trade.form.timeframe_units.${unit}`),
                      }))}
                      value={addTfUnit}
                      onChange={setAddTfUnit}
                      clearable
                    />
                    <Button variant="light" size="xs" onClick={handleAddChartTf}>
                      {t('trade.form.fields.chart_timeframes_add')}
                    </Button>
                  </Group>
                  {allDisplayed.length > 0 && (
                    <Group gap="xs">
                      {allDisplayed.map((tf) => {
                        const label = formatTimeframe(tf)
                        const isEntry = entryTfLabel !== null && label === entryTfLabel
                        if (isEntry) {
                          return (
                            <Badge
                              key={label}
                              variant="light"
                              color="blue"
                              size="lg"
                              className={classes.lockedChip}
                            >
                              {label}
                              <span className={classes.lockedChipNote}>
                                {t('trade.form.fields.chart_timeframes_entry_note')}
                              </span>
                            </Badge>
                          )
                        }
                        return (
                          <Badge
                            key={label}
                            variant="light"
                            size="lg"
                            rightSection={
                              <CloseButton
                                size="xs"
                                aria-label={t('trade.form.fields.chart_timeframes_remove_aria', {
                                  timeframe: label,
                                })}
                                onClick={() => handleRemoveChartTf(tf)}
                              />
                            }
                          >
                            {label}
                          </Badge>
                        )
                      })}
                    </Group>
                  )}
                  {overThreshold && (
                    <Alert variant="light" color="orange" icon={<IconAlertTriangle size={16} />}>
                      {t('trade.form.fields.chart_timeframes_warning', { count: warnThreshold })}
                    </Alert>
                  )}
                  <Text fz="xs" c="dimmed">
                    {t('trade.form.fields.chart_timeframes_hint')}
                  </Text>
                </Stack>
                <Group gap="xs" align="flex-end" wrap="nowrap">
                  <MultiSelect
                    flex={1}
                    label={t('trade.form.fields.tags_label')}
                    placeholder={
                      tagOptions.length === 0
                        ? t('trade.form.fields.tags_placeholder_empty')
                        : t('trade.form.fields.tags_placeholder')
                    }
                    searchable
                    clearable
                    data={tagOptions}
                    disabled={tagOptions.length === 0}
                    {...form.getInputProps('tag_ids')}
                  />
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    size="lg"
                    aria-label={t('trade.form.fields.tags_add_aria')}
                    onClick={() => setTagModalOpen(true)}
                  >
                    <IconPlus size={16} />
                  </ActionIcon>
                </Group>
                <Group gap="xs" align="flex-end" wrap="nowrap">
                  <MultiSelect
                    flex={1}
                    label={t('trade.form.fields.emotions_label')}
                    placeholder={
                      emotionOptions.length === 0
                        ? t('trade.form.fields.emotions_placeholder_empty')
                        : t('trade.form.fields.emotions_placeholder')
                    }
                    searchable
                    clearable
                    data={emotionOptions}
                    disabled={emotionOptions.length === 0}
                    renderOption={({ option }) => {
                      const emotion = emotionById.get(option.value)
                      return (
                        <Group gap="xs" wrap="nowrap">
                          {emotion && (
                            <Badge size="xs" variant="light" color={SEVERITY_COLOR[emotion.severity]}>
                              {emotion.severity}
                            </Badge>
                          )}
                          <span>{option.label}</span>
                        </Group>
                      )
                    }}
                    {...form.getInputProps('emotion_ids')}
                  />
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    size="lg"
                    aria-label={t('trade.form.fields.emotions_add_aria')}
                    onClick={() => setEmotionModalOpen(true)}
                  >
                    <IconPlus size={16} />
                  </ActionIcon>
                </Group>
                {emotionOptions.length === 0 && (
                  <Alert
                    variant="light"
                    color="blue"
                    icon={<IconInfoCircle size={18} />}
                  >
                    <Stack gap="xs" align="flex-start">
                      <Text size="sm">{t('trade.form.emotions_nudge.message')}</Text>
                      <Button
                        variant="light"
                        size="xs"
                        onClick={handleImportStarterEmotions}
                        loading={emotionsImporting}
                      >
                        {t('trade.form.emotions_nudge.import_button')}
                      </Button>
                    </Stack>
                  </Alert>
                )}
              </Stack>
            </Card>
          </Grid.Col>

          {/* RIGHT: Activities + Notes + Screenshots */}
          <Grid.Col span={{ base: 12, sm: 7 }}>
            <Stack gap="md">
              <Card shadow="sm" radius="md" padding="md">
                <Title order={4} mb="sm">
                  {t('trade.form.sections.activities')}
                </Title>
                <Stack gap="md">
                  <Input.Wrapper
                    label={t('trade.form.fields.direction_label')}
                    withAsterisk
                    error={form.errors.direction}
                  >
                    <SegmentedControl
                      fullWidth
                      color={direction ? DIRECTION_COLOR[direction] : undefined}
                      data={[
                        { value: 'Long', label: t('trade.direction.Long') },
                        { value: 'Short', label: t('trade.direction.Short') },
                      ]}
                      value={direction ?? ''}
                      onChange={(value) => form.setFieldValue('direction', value as TradeDirection)}
                    />
                  </Input.Wrapper>

                  <Grid gutter="md">
                    <Grid.Col span={{ base: 12, sm: 6 }}>
                      <NumberInput
                        label={t('trade.form.fields.stop_loss_label')}
                        placeholder={t('trade.form.fields.stop_loss_placeholder')}
                        withAsterisk
                        min={0}
                        step={0.0001}
                        {...form.getInputProps('stop_loss')}
                      />
                    </Grid.Col>
                    <Grid.Col span={{ base: 12, sm: 6 }}>
                      {/* Custom label row so the inline "Save as default" link
                          (an interactive control) sits beside the label without
                          being nested inside the input's <label> element. The
                          input keeps a clean accessible name via aria-label. */}
                      <Group gap="xs" justify="space-between" wrap="nowrap" mb={2}>
                        <Input.Label>{t('trade.form.fields.risk_label')}</Input.Label>
                        {riskSaved ? (
                          <Text component="span" size="xs" c="green">
                            {t('trade.form.fields.risk_default_saved')}
                          </Text>
                        ) : riskMatchesDefault ? (
                          <Text component="span" size="xs" c="dimmed">
                            {t('trade.form.fields.risk_default_label')}
                          </Text>
                        ) : riskDiffersFromDefault ? (
                          <Anchor
                            component="button"
                            type="button"
                            size="xs"
                            onClick={handleSaveDefaultRisk}
                          >
                            {t('trade.form.fields.risk_save_as_default')}
                          </Anchor>
                        ) : null}
                      </Group>
                      <NumberInput
                        aria-label={t('trade.form.fields.risk_label')}
                        placeholder={t('trade.form.fields.risk_placeholder')}
                        min={0}
                        max={100}
                        suffix="%"
                        {...form.getInputProps('risk_per_trade')}
                      />
                    </Grid.Col>
                  </Grid>

                  <Divider />

                  <Grid gutter="md">
                    {/* Entries */}
                    <Grid.Col span={{ base: 12, sm: 6 }}>
                      <Stack gap="xs" className={classes.execColumn}>
                        <Group gap="xs">
                          <Text fw={600} size="sm">
                            {t('trade.form.entries')}
                          </Text>
                          <Badge variant="light" color={DIRECTION_COLOR[direction ?? 'Long']} size="sm">
                            {entryType}
                          </Badge>
                        </Group>
                        {renderExecutionRows('entries', false)}
                        <Button
                          variant="light"
                          size="xs"
                          leftSection={<IconPlus size={16} />}
                          onClick={() => form.insertListItem('entries', emptyRow())}
                        >
                          {t('trade.form.add_entry')}
                        </Button>
                        {renderTotals(entryTotals)}
                      </Stack>
                    </Grid.Col>

                    {/* Exits */}
                    <Grid.Col span={{ base: 12, sm: 6 }}>
                      <Stack
                        gap="xs"
                        className={`${classes.execColumn} ${hasEntry ? '' : classes.execColumnDisabled}`}
                      >
                        <Group gap="xs">
                          <Text fw={600} size="sm">
                            {t('trade.form.exits')}
                          </Text>
                          <Badge variant="light" color={DIRECTION_COLOR[direction ?? 'Long']} size="sm">
                            {exitType}
                          </Badge>
                        </Group>
                        {form.values.exits.length === 0 ? (
                          <Text size="xs" c="dimmed">
                            {hasEntry
                              ? t('trade.form.exits_empty')
                              : t('trade.form.exits_locked')}
                          </Text>
                        ) : (
                          renderExecutionRows('exits', !hasEntry)
                        )}
                        <Button
                          variant="light"
                          size="xs"
                          leftSection={<IconPlus size={16} />}
                          disabled={!hasEntry}
                          onClick={() => form.insertListItem('exits', emptyRow())}
                        >
                          {t('trade.form.add_exit')}
                        </Button>
                        {renderTotals(exitTotals)}
                      </Stack>
                    </Grid.Col>
                  </Grid>

                  {exitExceedsEntry && (
                    <Text size="xs" c="orange">
                      {t('trade.form.validation.exit_exceeds_entry')}
                    </Text>
                  )}
                </Stack>
              </Card>

              {/* Notes & flags */}
              <Card shadow="sm" radius="md" padding="md">
                <Title order={4} mb="sm">
                  {t('trade.form.sections.notes')}
                </Title>
                <Stack gap="md">
                  <Textarea
                    label={t('trade.form.fields.notes_label')}
                    placeholder={t('trade.form.fields.notes_placeholder')}
                    autosize
                    minRows={3}
                    maxRows={10}
                    {...form.getInputProps('notes')}
                  />
                  <Checkbox
                    label={t('trade.form.fields.missed_opportunity_label')}
                    description={t('trade.form.fields.missed_opportunity_description')}
                    {...form.getInputProps('missed_opportunity', { type: 'checkbox' })}
                  />
                </Stack>
              </Card>

              {/* Screenshots */}
              <Card shadow="sm" radius="md" padding="md">
                <Title order={4} mb="sm">
                  {t('trade.form.sections.screenshots')}
                </Title>
                <Stack gap="md">
                  {screenshotError && (
                    <Alert color="orange" icon={<IconAlertTriangle size={20} />}>
                      {screenshotError}
                    </Alert>
                  )}
                  <FileButton
                    multiple
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleAddFiles}
                    disabled={submitting}
                    // FileButton's own `disabled` only guards the trigger click;
                    // disable the hidden input too so no file can be staged.
                    inputProps={{ disabled: submitting }}
                  >
                    {(props) => (
                      <Button
                        {...props}
                        variant="default"
                        disabled={submitting}
                        leftSection={<IconUpload size={16} />}
                      >
                        {t('trade.form.screenshots.add')}
                      </Button>
                    )}
                  </FileButton>
                  <Text size="xs" c="dimmed">
                    {t('trade.form.screenshots.hint')}
                  </Text>

                  {existingScreenshots.length > 0 && (
                    <SimpleGrid cols={{ base: 2, sm: 3 }}>
                      {existingScreenshots.map((shot) => (
                        <Card key={shot.id} padding={4} radius="sm" className={classes.preview}>
                          <Image
                            src={`/api/screenshots/${shot.filename}`}
                            height={100}
                            radius="sm"
                            fit="contain"
                            className={classes.previewImage}
                            alt={shot.label ?? shot.filename}
                          />
                          {shot.timeframe_value !== null && shot.timeframe_unit !== null && (
                            <Badge size="xs" variant="light" mt={4}>
                              {`${shot.timeframe_value}${shot.timeframe_unit}`}
                            </Badge>
                          )}
                          {shot.label && (
                            <Text size="xs" c="dimmed" mt={2} lineClamp={2}>
                              {shot.label}
                            </Text>
                          )}
                          <ActionIcon
                            variant="filled"
                            color="red"
                            size="sm"
                            radius="xl"
                            className={classes.removeButton}
                            aria-label={t('trade.form.screenshots.remove')}
                            onClick={() => removeExistingScreenshot(shot.id)}
                          >
                            <IconX size={14} />
                          </ActionIcon>
                        </Card>
                      ))}
                    </SimpleGrid>
                  )}

                  {staged.length > 0 && (
                    <Stack gap="sm">
                      {staged.map((shot, index) => (
                        <Card key={shot.url} padding="sm" radius="sm" withBorder>
                          <Group align="flex-start" wrap="nowrap" gap="sm">
                            <Image
                              src={shot.url}
                              w={120}
                              h={90}
                              radius="sm"
                              fit="contain"
                              className={classes.previewImage}
                              alt={shot.file.name}
                            />
                            <Stack gap="xs" flex={1}>
                              <Grid gutter="xs">
                                <Grid.Col span={6}>
                                  <NumberInput
                                    aria-label={t('trade.form.fields.timeframe_value_label')}
                                    placeholder={t('trade.form.fields.timeframe_value_placeholder')}
                                    min={1}
                                    allowDecimal={false}
                                    value={shot.timeframe_value}
                                    disabled={submitting}
                                    onChange={(value) =>
                                      updateStaged(index, { timeframe_value: value })
                                    }
                                    error={
                                      showScreenshotErrors && !isPositiveNumber(shot.timeframe_value)
                                        ? t('trade.form.validation.timeframe_value_required')
                                        : null
                                    }
                                  />
                                </Grid.Col>
                                <Grid.Col span={6}>
                                  <Select
                                    aria-label={t('trade.form.fields.timeframe_unit_label')}
                                    placeholder={t('trade.form.fields.timeframe_unit_placeholder')}
                                    data={TIMEFRAME_UNITS.map((unit) => ({
                                      value: unit,
                                      label: t(`trade.form.timeframe_units.${unit}`),
                                    }))}
                                    value={shot.timeframe_unit}
                                    disabled={submitting}
                                    onChange={(value) =>
                                      updateStaged(index, { timeframe_unit: value })
                                    }
                                    error={
                                      showScreenshotErrors && !shot.timeframe_unit
                                        ? t('trade.form.validation.timeframe_unit_required')
                                        : null
                                    }
                                  />
                                </Grid.Col>
                              </Grid>
                              <TextInput
                                aria-label={t('trade.form.screenshots.label_label')}
                                placeholder={t('trade.form.screenshots.label_placeholder')}
                                value={shot.label}
                                disabled={submitting}
                                onChange={(event) =>
                                  updateStaged(index, { label: event.currentTarget.value })
                                }
                              />
                              {shot.error && (
                                <Text size="xs" c="red">
                                  {shot.error}
                                </Text>
                              )}
                            </Stack>
                            <ActionIcon
                              variant="subtle"
                              color="red"
                              size="sm"
                              aria-label={t('trade.form.screenshots.remove')}
                              disabled={submitting}
                              onClick={() => removeStagedFile(index)}
                            >
                              <IconX size={14} />
                            </ActionIcon>
                          </Group>
                        </Card>
                      ))}
                    </Stack>
                  )}
                </Stack>
              </Card>
            </Stack>
          </Grid.Col>
        </Grid>
      </Stack>

      <AssetModal
        opened={assetModalOpen}
        asset={null}
        onClose={() => setAssetModalOpen(false)}
        onSaved={handleAssetCreated}
      />
      <TagModal
        opened={tagModalOpen}
        tag={null}
        onClose={() => setTagModalOpen(false)}
        onSaved={handleTagCreated}
      />
      <EmotionModal
        opened={emotionModalOpen}
        emotion={null}
        onClose={() => setEmotionModalOpen(false)}
        onSaved={handleEmotionCreated}
      />
    </form>
  )
}
