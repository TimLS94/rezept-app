import { useState, useCallback, useEffect } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, ScrollView, ActivityIndicator, Alert, TextInput,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { explainDeniedPermission } from '../lib/permissions';
import { useAuth } from '../lib/auth';
import {
  detectFridgeItems, matchRecipes, getFridgeQuota, recordFridgeScan,
  saveScan, loadScan, clearScan, suggestRecipes, type AiRecipe,
  FRIDGE_SCAN_LIMIT, type RecipeMatch, type FridgeQuota,
} from '../lib/fridge';
import { addRecipesToShoppingList } from '../lib/shopping';
import { fetchCookableRecipes } from '../lib/recipes';
import { fetchMyRecipes } from '../lib/myRecipes';

// Which shelf the suggestions come off. Three different kinds of trust:
// creators published theirs, you wrote yours, and nobody has read the third.
type Source = 'creators' | 'cookbook' | 'ai';

const SOURCES: { id: Source; label: string }[] = [
  { id: 'creators', label: 'Creators' },
  { id: 'cookbook', label: 'My cookbook' },
  { id: 'ai', label: 'AI ideas' },
];

// Named causes, not one apology. "Try again" is right for a flaky model and
// useless for a key that was never configured.
const SUGGEST_ERRORS: Record<string, string> = {
  'quota-exceeded': 'The daily AI limit is used up. Try again tomorrow.',
  'no-key': 'The AI key is not configured in this build.',
  'nothing-found': 'Nothing cookable came out of this list. Add a couple more ingredients.',
  'response-truncated': 'The answer was cut off. Try again.',
  'no-items': 'Scan your fridge first.',
};
import Paywall from '../components/Paywall';
import FridgeArt from '../components/FridgeArt';
import { COLORS, FONTS, RADIUS } from '../lib/theme';
import { HEADER_TOP } from '../lib/layout';
import { foodIcon } from '../lib/foodIcons';

const MAX_PHOTOS = 3;

type Shot = { uri: string; base64: string };

const agoText = (at: number) => {
  const mins = Math.floor((Date.now() - at) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
};

// "…again on Tuesday" reads better than a raw date, but only inside the week
// the window actually rolls over in.
function quotaResetText(quota: { resets_at: string | null }): string {
  if (!quota.resets_at) return `You get ${FRIDGE_SCAN_LIMIT} scans every 7 days.`;
  const when = new Date(quota.resets_at);
  const days = Math.max(0, Math.ceil((when.getTime() - Date.now()) / 86_400_000));
  if (days <= 0) return 'Your next scan is available now.';
  if (days === 1) return 'Your next scan unlocks tomorrow.';
  return `Your next scan unlocks in ${days} days.`;
}

export default function FridgeScreen() {
  const { isPremium, isGuest, refresh } = useAuth();
  const [shots, setShots] = useState<Shot[]>([]);
  const [scanning, setScanning] = useState(false);
  const [items, setItems] = useState<string[] | null>(null);
  const [typed, setTyped] = useState('');
  const [matches, setMatches] = useState<RecipeMatch[]>([]);
  // Your own saved recipes, ranked the same way. A separate list rather than
  // one pool with a flag: they come from a different table, and merging them
  // would bury the five recipes you cook most under four hundred you have
  // never seen.
  const [mine, setMine] = useState<RecipeMatch[]>([]);
  const [source, setSource] = useState<Source>('creators');
  const [suggestions, setSuggestions] = useState<AiRecipe[] | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [openSuggestion, setOpenSuggestion] = useState<string | null>(null);
  const [showPaywall, setShowPaywall] = useState(false);
  const [quota, setQuota] = useState<FridgeQuota | null>(null);
  const [scannedAt, setScannedAt] = useState<number | null>(null);
  const [addingFor, setAddingFor] = useState<string | null>(null);

  useEffect(() => {
    if (isPremium) getFridgeQuota().then(setQuota);
  }, [isPremium]);

  // A scan costs one of three weekly slots, so it survives leaving the screen
  // and restarting the app. Only the detected items are stored; the matches are
  // recomputed here so they track the current recipe catalogue and whatever the
  // One ranking pass over both shelves. Ranking itself is local and free —
  // the only cost is fetching the recipes — so correcting the ingredient list
  // re-ranks everything without touching the AI or the weekly scan quota.
  const rankBoth = useCallback(async (list: string[]) => {
    const [published, saved] = await Promise.all([
      fetchCookableRecipes(),
      fetchMyRecipes().catch(() => []),
    ]);
    setMatches(matchRecipes(published, list));
    // matchRecipes only ever reads `ingredients`, which MyRecipe has. The
    // fields it lacks (categories, kidApproved) are display-only and this
    // path never reaches them.
    setMine(matchRecipes(saved as any, list));
  }, []);

  // Generated when the shelf is opened, not when the scan finishes. Most
  // people will never open it, and every call costs real money — paying for
  // three invented recipes nobody asked to see is a bill that only turns up
  // at the end of the month.
  const generate = useCallback(async () => {
    if (!items?.length || suggesting) return;
    setSuggesting(true);
    setSuggestError(null);
    const r = await suggestRecipes(items);
    setSuggesting(false);
    if (r.success) {
      setSuggestions(r.recipes);
      // Stored with the scan, so switching shelves — or coming back
      // tomorrow — never asks the model the same question twice.
      await saveScan(items, r.recipes);
    } else {
      setSuggestError(SUGGEST_ERRORS[r.error] ?? 'Could not think of anything. Try again.');
    }
  }, [items, suggesting]);

  useEffect(() => {
    if (source !== 'ai' || !items?.length) return;
    if (suggestions || suggesting || suggestError) return;
    generate();
  }, [source, items, suggestions, suggesting, suggestError, generate]);

  /** Which shelf the ranked list below is reading from. */
  const shelf = source === 'cookbook' ? mine : matches;

  // user has since unlocked.
  useEffect(() => {
    if (!isPremium) return;
    let active = true;
    (async () => {
      const saved = await loadScan();
      if (!active || !saved?.items.length) return;
      setItems(saved.items);
      setScannedAt(saved.at);
      if (saved.suggestions?.length) setSuggestions(saved.suggestions);
      if (active) await rankBoth(saved.items);
    })();
    return () => { active = false; };
  }, [isPremium]);

  // Multi-shot capture: the library takes up to three in one multi-select, the
  // camera confirms each shot and offers to continue. The confirmation is the
  // point — silently reopening the camera reads as "my photo wasn't accepted",
  // and it also gave the previous modal no time to dismiss before the next
  // launch, which came straight back as cancelled.
  const addShots = async (from: 'camera' | 'library') => {
    const room = MAX_PHOTOS - shots.length;
    if (room <= 0) return;

    const perm = from === 'camera'
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      explainDeniedPermission(
        perm,
        from === 'camera' ? 'to photograph your fridge' : 'to pick a photo',
      );
      return;
    }

    const base = {
      mediaTypes: ['images'] as ImagePicker.MediaType[],
      // Recognising food needs far less detail than a photo carries, and the
      // whole batch has to fit in one request now that it goes through our
      // own function rather than straight to Google.
      quality: 0.35,
      base64: true,
    };

    // Each photo is committed to state the moment it comes back, never held in
    // a local array until the loop finishes. The previous version collected
    // everything first, so one hiccup — a throw, or the second launch returning
    // `canceled` because the first modal was still dismissing — silently threw
    // away shots the user had already taken.
    const commit = (a: { uri: string; base64?: string | null }) => {
      if (!a.base64) return false;
      setShots(prev => [...prev, { uri: a.uri, base64: a.base64! }].slice(0, MAX_PHOTOS));
      setItems(null);   // new photos invalidate the previous result
      setMatches([]);
      return true;
    };

    if (from === 'library') {
      const result = await ImagePicker.launchImageLibraryAsync({
        ...base,
        allowsMultipleSelection: true,
        selectionLimit: room,
      });
      if (result.canceled) return;
      for (const a of result.assets) commit(a);
      return;
    }

    for (let i = 0; i < room; i++) {
      let result: ImagePicker.ImagePickerResult;
      try {
        result = await ImagePicker.launchCameraAsync(base);
      } catch {
        // Camera unavailable or busy — keep whatever was already taken.
        break;
      }
      if (result.canceled) break;          // cancelling means "that's enough"
      if (!commit(result.assets[0])) break;

      const total = shots.length + i + 1;
      if (total >= MAX_PHOTOS) break;
      if (!(await askForAnother(total))) break;
    }
  };

  // Resolves true if the user wants to keep shooting. Also serves as the beat
  // that lets the camera modal dismiss before the next launch.
  const askForAnother = (taken: number) =>
    new Promise<boolean>(resolve => {
      Alert.alert(
        `Photo ${taken} of ${MAX_PHOTOS} added`,
        'Add another angle — a second shelf, the door, or the freezer?',
        [
          { text: 'Done', style: 'cancel', onPress: () => resolve(false) },
          { text: 'Take another', onPress: () => resolve(true) },
        ],
        { cancelable: false },
      );
    });

  const removeShot = (index: number) => {
    setShots(prev => prev.filter((_, i) => i !== index));
    setItems(null);
    setMatches([]);
  };

  const scan = async () => {
    if (!shots.length) return;

    // Cheap pre-check so we don't pay for an AI call the server will reject.
    // Not the enforcement point — record_fridge_scan re-checks server-side.
    const current = await getFridgeQuota();
    setQuota(current);
    if (current.remaining <= 0) {
      Alert.alert('No scans left', quotaResetText(current));
      return;
    }

    setScanning(true);
    try {
      const detected = await detectFridgeItems(shots.map(s => s.base64));
      if (!detected.success) {
        const message = {
          'no-key': 'The AI key is not configured in this build.',
          'nothing-found': "I couldn't identify any food in those photos. Try a brighter, closer shot.",
          'no-images': 'Add at least one photo first.',
          // Not the user's fault and not fixable by retaking the photo — say so.
          'response-truncated': 'Your fridge had more in it than the scan could list in one go. Please try again.',
          'photos-too-large': 'Those photos are too big to send in one go. Try again with fewer of them.',
          'quota-exceeded': "You've used today's scans. They reset tomorrow.",
        }[detected.error] ??
          // Anything else is a real fault, and the reason is worth showing:
          // "please try again" on a broken session or a rejected upload just
          // sends people round the same loop.
          `The scan failed (${detected.error}). Please try again.`;
        Alert.alert('No results', message);
        return;
      }
      // Booked only now: a scan that errored out shouldn't cost the user one of
      // their three. The AI call is already paid for either way, but failures
      // are rare and charging for them is the worse deal for a paying customer.
      const booked = await recordFridgeScan(detected.items.length);
      setQuota(booked);
      if (!booked.ok) {
        Alert.alert('No scans left', quotaResetText(booked));
        return;
      }

      setItems(detected.items);
      await rankBoth(detected.items);
      setScannedAt(Date.now());
      await saveScan(detected.items);
      // A new scan is a different fridge. Ideas invented from the old one
      // would quietly suggest things you no longer have.
      setSuggestions(null);
      setSuggestError(null);
    } finally {
      setScanning(false);
    }
  };

  // Both corrections take the same path: change the list, save it, re-rank
  // locally. Neither costs a second AI call, and neither costs a scan.
  const useItems = useCallback(async (next: string[]) => {
    setItems(next);
    await saveScan(next);   // the correction sticks too, not just the raw scan
    await rankBoth(next);
    // Same reason as after a scan: the ideas were built from the list that
    // just changed. Re-opening the shelf asks again.
    setSuggestions(null);
    setSuggestError(null);
  }, [rankBoth]);

  const dropItem = useCallback(async (item: string) => {
    if (!items) return;
    useItems(items.filter(i => i !== item));
  }, [items, useItems]);

  /**
   * Add something the camera could not see.
   *
   * A photo shows the front of one shelf. The tin at the back, the freezer,
   * the thing already on the counter — none of that is in the picture, and
   * before this the only way to include it was to spend another of three
   * weekly scans photographing it. Typing costs nothing.
   */
  const addItem = useCallback(async () => {
    const name = typed.trim().toLowerCase();
    if (!name) return;
    const current = items ?? [];
    if (current.some(i => i.toLowerCase() === name)) {
      setTyped('');
      return;   // already there; silently accepting a duplicate would be a lie
    }
    setTyped('');
    useItems([...current, name]);
  }, [typed, items, useItems]);

  const reset = () => {
    setShots([]);
    setItems(null);
    setMatches([]);
    setScannedAt(null);
    clearScan();
  };

  // Put just the missing items on the shopping list, tagged with the recipe so
  // the list shows what they're for. What's already in the fridge is left off —
  // that's the whole point of having scanned it.
  const addMissing = async (m: RecipeMatch) => {
    if (!m.missing.length) return;
    setAddingFor(m.recipe.id);
    const result = await addRecipesToShoppingList([
      { recipe: m.recipe, ingredients: m.missing },
    ]);
    setAddingFor(null);
    if ('error' in result) {
      Alert.alert('Sign in required', 'Sign in to build a shopping list.');
      return;
    }
    Alert.alert(
      'Added to your list',
      `${m.missing.length} item${m.missing.length === 1 ? '' : 's'} for ${m.recipe.title}.`,
      [
        { text: 'Keep browsing', style: 'cancel' },
        { text: 'Open list', onPress: () => router.push('/shopping') },
      ],
    );
  };

  const header = (
    <View style={styles.header}>
      <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
        <Ionicons name="chevron-back" size={24} color={COLORS.navy} />
      </TouchableOpacity>
      <Text style={styles.headerTitle}>Fridge Scan</Text>
      <View style={{ width: 40 }} />
    </View>
  );

  // ── Gates ────────────────────────────────────────────────────────────────
  if (isGuest) {
    return (
      <View style={styles.container}>
        {header}
        <View style={styles.gate}>
          <Text style={styles.gateIcon}>🧊</Text>
          <Text style={styles.gateTitle}>Sign in to scan</Text>
          <Text style={styles.gateText}>Fridge Scan is part of Premium. Sign in to get started.</Text>
          <TouchableOpacity style={styles.gateBtn} onPress={() => router.push('/login')}>
            <Text style={styles.gateBtnText}>Sign in</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  if (!isPremium) {
    return (
      <View style={styles.container}>
        {header}
        <View style={styles.gate}>
          <Text style={styles.gateIcon}>🧊</Text>
          <Text style={styles.gateTitle}>A Premium feature</Text>
          <Text style={styles.gateText}>
            Photograph your fridge and let AI work out what you can cook tonight — ranked by how little you'd have to buy.
          </Text>
          <TouchableOpacity style={styles.gateBtn} onPress={() => setShowPaywall(true)}>
            <Text style={styles.gateBtnText}>Unlock Premium</Text>
          </TouchableOpacity>
        </View>
        <Paywall visible={showPaywall} onClose={() => setShowPaywall(false)} onSubscribed={refresh} />
      </View>
    );
  }

  // ── Main ─────────────────────────────────────────────────────────────────
  return (
    <View style={styles.container}>
      {header}
      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        {/* Shown whenever no photos are staged — this is the header of the
            scan area, not a one-time splash.
            It used to also require an empty result list, which meant anyone
            with a previous scan never saw it: loadScan() restores the last
            results on mount, so `items` is already full the moment the screen
            opens. */}
        {shots.length === 0 && (
          <View style={styles.hero}>
            <FridgeArt scanning={scanning} />
            <Text style={styles.heroTitle}>See what you can cook right now</Text>
            <Text style={styles.heroText}>
              Photograph your fridge and get recipes ranked by how little you still
              have to buy.
            </Text>
          </View>
        )}

        <Text style={styles.lead}>
          Take up to {MAX_PHOTOS} photos of your fridge, freezer or pantry. Keep the door wide open and the shelves visible.
        </Text>

        {quota && (
          <View style={styles.quotaBar}>
            <Ionicons
              name={quota.remaining > 0 ? 'sparkles-outline' : 'time-outline'}
              size={16}
              color={quota.remaining > 0 ? COLORS.orange : COLORS.warmGray}
            />
            <Text style={styles.quotaText}>
              {quota.remaining > 0
                ? `${quota.remaining} of ${quota.limit} scans left this week`
                : quotaResetText(quota)}
            </Text>
          </View>
        )}

        {/* Photo tray */}
        <View style={styles.tray}>
          {shots.map((shot, i) => (
            <View key={shot.uri} style={styles.thumbWrap}>
              <Image source={{ uri: shot.uri }} style={styles.thumb} contentFit="cover" />
              <TouchableOpacity style={styles.thumbRemove} onPress={() => removeShot(i)}>
                <Ionicons name="close" size={14} color="#FFF" />
              </TouchableOpacity>
            </View>
          ))}
          {shots.length < MAX_PHOTOS && (
            <>
              <TouchableOpacity style={styles.addTile} onPress={() => addShots('camera')}>
                <Ionicons name="camera-outline" size={24} color={COLORS.navy} />
                <Text style={styles.addTileText}>Camera</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.addTile} onPress={() => addShots('library')}>
                <Ionicons name="images-outline" size={24} color={COLORS.navy} />
                <Text style={styles.addTileText}>Photos</Text>
              </TouchableOpacity>
            </>
          )}
        </View>

        {/* No scan yet: you can still say what you have. Three scans a week is
            not many, and someone who knows their own fridge should not have
            to spend one to be told. */}
        {!items && (
          <View style={styles.addRow}>
            <Text style={styles.addIcon}>{typed.trim() ? foodIcon(typed) : '✍️'}</Text>
            <TextInput
              style={styles.addInput}
              value={typed}
              onChangeText={setTyped}
              onSubmitEditing={addItem}
              placeholder="Or type what you have — no scan needed"
              placeholderTextColor={COLORS.warmGray}
              autoCapitalize="none"
              returnKeyType="done"
            />
            <TouchableOpacity
              style={[styles.addItemBtn, !typed.trim() && styles.addItemBtnOff]}
              onPress={addItem}
              disabled={!typed.trim()}
            >
              <Text style={styles.addItemBtnText}>Add</Text>
            </TouchableOpacity>
          </View>
        )}

        <TouchableOpacity
          style={[styles.scanBtn, (!shots.length || scanning || quota?.remaining === 0) && styles.scanBtnDisabled]}
          onPress={scan}
          disabled={!shots.length || scanning || quota?.remaining === 0}
          activeOpacity={0.85}
        >
          {scanning
            ? <ActivityIndicator color="#FFF" />
            : <Text style={styles.scanBtnText}>{items ? 'Scan again' : 'Scan my fridge'}</Text>}
        </TouchableOpacity>

        {/* What the AI saw */}
        {items && (
          <>
            <View style={styles.sectionHead}>
              <Text style={styles.sectionTitle}>
                Found {items.length} ingredients{scannedAt ? ` · ${agoText(scannedAt)}` : ''}
              </Text>
              <TouchableOpacity onPress={reset}><Text style={styles.resetText}>Start over</Text></TouchableOpacity>
            </View>
            <Text style={styles.hint}>
              Tap anything it got wrong to remove it, and add whatever the photo missed —
              the back of the shelf, the freezer, the tin in the cupboard. Neither costs
              a scan.
            </Text>
            <View style={styles.chips}>
              {items.map(item => (
                <TouchableOpacity key={item} style={styles.chip} onPress={() => dropItem(item)}>
                  <Text style={styles.chipIcon}>{foodIcon(item)}</Text>
                  <Text style={styles.chipText}>{item}</Text>
                  <Ionicons name="close" size={13} color={COLORS.warmGray} />
                </TouchableOpacity>
              ))}
            </View>

            <View style={styles.addRow}>
              <Text style={styles.addIcon}>{typed.trim() ? foodIcon(typed) : '➕'}</Text>
              <TextInput
                style={styles.addInput}
                value={typed}
                onChangeText={setTyped}
                onSubmitEditing={addItem}
                placeholder="Add what else you have"
                placeholderTextColor={COLORS.warmGray}
                autoCapitalize="none"
                returnKeyType="done"
              />
              <TouchableOpacity
                style={[styles.addItemBtn, !typed.trim() && styles.addItemBtnOff]}
                onPress={addItem}
                disabled={!typed.trim()}
              >
                <Text style={styles.addItemBtnText}>Add</Text>
              </TouchableOpacity>
            </View>

            <Text style={styles.sectionTitle}>Cook tonight</Text>

            {/* Three shelves, three kinds of trust: creators published theirs,
                you wrote yours, and the third was invented just now. They are
                tabs rather than one merged list for exactly that reason — a
                reader has to be able to tell which is which without reading
                the small print. */}
            <View style={styles.sourceRow}>
              {SOURCES.map(s => (
                <TouchableOpacity
                  key={s.id}
                  style={[styles.sourceTab, source === s.id && styles.sourceTabOn]}
                  onPress={() => setSource(s.id)}
                >
                  <Text style={[styles.sourceTabText, source === s.id && styles.sourceTabTextOn]}>
                    {s.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {source === 'ai' ? (
              <View>
                <View style={styles.aiWarn}>
                  <Ionicons name="alert-circle-outline" size={16} color="#9A3412" />
                  <Text style={styles.aiWarnText}>
                    Made up by AI from your ingredients just now. Nobody has cooked or checked these —
                    read them through before you start, and check anything you are allergic to yourself.
                  </Text>
                </View>

                {suggesting ? (
                  <View style={styles.aiBusy}>
                    <ActivityIndicator color={COLORS.orange} />
                    <Text style={styles.empty}>Thinking of three dishes…</Text>
                  </View>
                ) : suggestError ? (
                  <View>
                    <Text style={styles.empty}>{suggestError}</Text>
                    <TouchableOpacity style={styles.addBtn} onPress={() => { setSuggestError(null); generate(); }}>
                      <Ionicons name="refresh" size={14} color={COLORS.navy} />
                      <Text style={styles.addBtnText}>Try again</Text>
                    </TouchableOpacity>
                  </View>
                ) : !suggestions?.length ? (
                  <Text style={styles.empty}>No ideas yet.</Text>
                ) : (
                  suggestions.map((s, i) => {
                    const open = openSuggestion === `${i}-${s.title}`;
                    return (
                      <TouchableOpacity
                        key={`${i}-${s.title}`}
                        style={styles.aiCard}
                        activeOpacity={0.85}
                        onPress={() => setOpenSuggestion(open ? null : `${i}-${s.title}`)}
                      >
                        <Text style={styles.cardTitle}>{s.title}</Text>
                        <View style={styles.badgeRow}>
                          <View style={[styles.badge, s.missing.length === 0 ? styles.badgeGreen : styles.badgeOrange]}>
                            <Text style={[styles.badgeText, s.missing.length === 0 ? styles.badgeTextGreen : styles.badgeTextOrange]}>
                              {s.missing.length === 0 ? 'Ready to cook' : `Buy ${s.missing.length}`}
                            </Text>
                          </View>
                          {s.minutes > 0 && <Text style={styles.coverage}>{s.minutes} min</Text>}
                        </View>
                        {s.missing.length > 0 && (
                          <Text style={styles.missing} numberOfLines={2}>
                            Missing: {s.missing.join(', ')}
                          </Text>
                        )}

                        {open ? (
                          <View style={styles.aiOpen}>
                            {s.ingredients.map((ing, n) => (
                              <Text key={n} style={styles.aiLine}>• {ing}</Text>
                            ))}
                            <View style={{ height: 8 }} />
                            {s.steps.map((step, n) => (
                              <Text key={n} style={styles.aiLine}>{n + 1}. {step}</Text>
                            ))}
                          </View>
                        ) : (
                          <Text style={styles.aiMore}>Tap to read</Text>
                        )}
                      </TouchableOpacity>
                    );
                  })
                )}
              </View>
            ) : shelf.length === 0 ? (
              <Text style={styles.empty}>
                {source === 'cookbook'
                  ? 'Nothing in your cookbook matches yet. Save or import a few recipes and they turn up here.'
                  : 'No recipes to match against yet.'}
              </Text>
            ) : (
              shelf.slice(0, 10).map(m => (
                <TouchableOpacity
                  key={m.recipe.id}
                  style={styles.card}
                  activeOpacity={0.85}
                  onPress={() => router.push(`/recipe/${m.recipe.id}`)}
                >
                  <Image source={{ uri: m.recipe.image }} style={styles.cardImage} contentFit="cover" />
                  <View style={styles.cardBody}>
                    <Text style={styles.cardTitle} numberOfLines={2}>{m.recipe.title}</Text>
                    <View style={styles.badgeRow}>
                      <View style={[styles.badge, m.missing.length === 0 ? styles.badgeGreen : styles.badgeOrange]}>
                        <Text style={[styles.badgeText, m.missing.length === 0 ? styles.badgeTextGreen : styles.badgeTextOrange]}>
                          {m.missing.length === 0 ? 'Ready to cook' : `Buy ${m.missing.length}`}
                        </Text>
                      </View>
                      <Text style={styles.coverage}>{Math.round(m.coverage * 100)}% in your fridge</Text>
                    </View>
                    {m.missing.length > 0 && (
                      <>
                        <Text style={styles.missing} numberOfLines={2}>
                          Missing: {m.missing.map(i => i.name).join(', ')}
                        </Text>
                        <TouchableOpacity
                          style={styles.addBtn}
                          onPress={() => addMissing(m)}
                          disabled={addingFor !== null}
                        >
                          <Ionicons name="cart-outline" size={14} color={COLORS.navy} />
                          <Text style={styles.addBtnText}>
                            {addingFor === m.recipe.id
                              ? 'Adding…'
                              : `Add ${m.missing.length} missing to list`}
                          </Text>
                        </TouchableOpacity>
                      </>
                    )}
                  </View>
                </TouchableOpacity>
              ))
            )}
          </>
        )}

        <View style={{ height: 40 }} />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.cream },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 12, paddingTop: HEADER_TOP, paddingBottom: 14,
    backgroundColor: COLORS.card, borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  backBtn: { width: 40, height: 40, justifyContent: 'center', alignItems: 'center' },
  headerTitle: { fontFamily: FONTS.display, fontSize: 18, color: COLORS.navy, letterSpacing: 0.3 },
  body: { padding: 20 },
  hero: { alignItems: 'center', paddingTop: 8, paddingBottom: 20 },
  heroTitle: {
    fontFamily: 'Anton_400Regular',
    fontSize: 22,
    color: COLORS.navy,
    marginTop: 18,
    textAlign: 'center',
  },
  heroText: {
    fontSize: 14,
    color: COLORS.warmGray,
    textAlign: 'center',
    lineHeight: 20,
    marginTop: 6,
    paddingHorizontal: 20,
  },
  lead: { fontFamily: FONTS.body, fontSize: 14, color: COLORS.warmGray, lineHeight: 20, marginBottom: 14 },
  quotaBar: {
    flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: COLORS.card,
    borderWidth: 1, borderColor: COLORS.border, borderRadius: RADIUS.md,
    paddingHorizontal: 13, paddingVertical: 10, marginBottom: 18,
  },
  quotaText: { fontFamily: FONTS.medium, fontSize: 13, color: COLORS.charcoal },

  gate: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 32 },
  gateIcon: { fontSize: 52, marginBottom: 14 },
  gateTitle: { fontFamily: FONTS.display, fontSize: 24, color: COLORS.navy, marginBottom: 8 },
  gateText: { fontFamily: FONTS.body, fontSize: 14.5, color: COLORS.warmGray, textAlign: 'center', lineHeight: 21, marginBottom: 22 },
  gateBtn: { backgroundColor: COLORS.orange, paddingHorizontal: 28, paddingVertical: 14, borderRadius: 24 },
  gateBtnText: { fontFamily: FONTS.bold, fontSize: 15, color: '#FFF' },

  tray: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 18 },
  thumbWrap: { position: 'relative' },
  thumb: { width: 92, height: 92, borderRadius: RADIUS.md },
  thumbRemove: {
    position: 'absolute', top: -6, right: -6, width: 24, height: 24, borderRadius: 12,
    backgroundColor: COLORS.navy, justifyContent: 'center', alignItems: 'center',
  },
  addTile: {
    width: 92, height: 92, borderRadius: RADIUS.md, borderWidth: 1, borderColor: COLORS.border,
    borderStyle: 'dashed', backgroundColor: COLORS.card, justifyContent: 'center', alignItems: 'center', gap: 4,
  },
  addTileText: { fontFamily: FONTS.medium, fontSize: 12, color: COLORS.navy },

  scanBtn: { backgroundColor: COLORS.orange, borderRadius: 26, paddingVertical: 16, alignItems: 'center' },
  scanBtnDisabled: { backgroundColor: '#E8D9C8' },
  scanBtnText: { fontFamily: FONTS.bold, fontSize: 15, color: '#FFF', letterSpacing: 0.3 },

  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 28 },
  sectionTitle: { fontFamily: FONTS.display, fontSize: 20, color: COLORS.navy, marginTop: 28, marginBottom: 10 },
  resetText: { fontFamily: FONTS.semibold, fontSize: 13, color: COLORS.orange, marginTop: 28 },
  hint: { fontFamily: FONTS.body, fontSize: 12.5, color: COLORS.warmGray, marginBottom: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: COLORS.card,
    borderWidth: 1, borderColor: COLORS.border, borderRadius: 18, paddingHorizontal: 12, paddingVertical: 7,
  },
  chipIcon: { fontSize: 14 },
  addRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: '#FFF', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8,
    borderWidth: 1, borderColor: '#EFE7DC', marginTop: 12, marginBottom: 4,
  },
  addIcon: { fontSize: 17 },
  addInput: { flex: 1, fontFamily: FONTS.body, fontSize: 15, color: COLORS.charcoal, paddingVertical: 6 },
  addItemBtn: { backgroundColor: COLORS.orange, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 8 },
  addItemBtnOff: { backgroundColor: '#E6DED2' },
  addItemBtnText: { color: '#FFF', fontSize: 13, fontWeight: '700' },
  chipText: { fontFamily: FONTS.medium, fontSize: 13, color: COLORS.charcoal },

  empty: { fontFamily: FONTS.body, fontSize: 13.5, color: COLORS.warmGray },

  sourceRow: { flexDirection: 'row', gap: 8, marginBottom: 14 },
  sourceTab: {
    paddingHorizontal: 13, paddingVertical: 7, borderRadius: 999,
    backgroundColor: COLORS.card, borderWidth: 1, borderColor: '#EFE7DC',
  },
  sourceTabOn: { backgroundColor: COLORS.navy, borderColor: COLORS.navy },
  sourceTabText: { fontFamily: FONTS.semibold, fontSize: 12.5, color: COLORS.warmGray },
  sourceTabTextOn: { color: '#FFFFFF' },

  // Amber, not red: this is a caveat, not a failure. It stays above the list
  // at all times rather than appearing once — somebody scrolling back to a
  // recipe tomorrow needs to know it was invented just as much as they did
  // when it appeared.
  aiWarn: {
    flexDirection: 'row', gap: 8, alignItems: 'flex-start',
    backgroundColor: '#FFF7ED', borderWidth: 1, borderColor: '#FDE4CC',
    borderRadius: RADIUS.md, padding: 11, marginBottom: 14,
  },
  aiWarnText: { flex: 1, fontFamily: FONTS.body, fontSize: 12, lineHeight: 17, color: '#9A3412' },
  aiBusy: { alignItems: 'center', gap: 10, paddingVertical: 24 },
  aiCard: {
    backgroundColor: COLORS.card, borderRadius: RADIUS.md, padding: 14, marginBottom: 12,
    borderWidth: 1, borderColor: '#EFE7DC',
  },
  aiOpen: { marginTop: 10, borderTopWidth: 1, borderTopColor: '#EFE7DC', paddingTop: 10, gap: 4 },
  aiLine: { fontFamily: FONTS.body, fontSize: 13, lineHeight: 19, color: COLORS.navy },
  aiMore: { marginTop: 8, fontFamily: FONTS.semibold, fontSize: 12, color: COLORS.orange },

  card: {
    flexDirection: 'row', backgroundColor: COLORS.card, borderRadius: RADIUS.md, marginBottom: 12,
    overflow: 'hidden', borderWidth: 1, borderColor: COLORS.border,
  },
  cardImage: { width: 104, height: 104 },
  cardBody: { flex: 1, padding: 13, justifyContent: 'center' },
  cardTitle: { fontFamily: FONTS.semibold, fontSize: 15.5, color: COLORS.navy, marginBottom: 7 },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  badge: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: 12 },
  badgeGreen: { backgroundColor: '#E8F5E9' },
  badgeOrange: { backgroundColor: '#FFF3EC' },
  badgeText: { fontFamily: FONTS.semibold, fontSize: 11.5 },
  badgeTextGreen: { color: COLORS.green },
  badgeTextOrange: { color: COLORS.orange },
  coverage: { fontFamily: FONTS.body, fontSize: 12, color: COLORS.warmGray },
  missing: { fontFamily: FONTS.body, fontSize: 12, color: COLORS.warmGray, marginTop: 6 },
  addBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    marginTop: 9, paddingVertical: 8, borderRadius: 10,
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.cream,
  },
  addBtnText: { fontFamily: FONTS.semibold, fontSize: 12.5, color: COLORS.navy },
});
