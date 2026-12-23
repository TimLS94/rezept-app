import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Avatar from '../../components/Avatar';
import { fetchCookCounts } from '../../lib/engagement';
import EngagementRow from '../../components/EngagementRow';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Animated,
  Easing,
  PanResponder,
  Dimensions,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { Image } from 'expo-image';
import { router, useFocusEffect } from 'expo-router';
import {
  RECIPES,
  Recipe,
  DietaryTag,
  DIETARY_TAGS,
} from '../../data/recipes';
import { fetchDbRecipes } from '../../lib/recipes';
import { loadPreferences } from '../../lib/preferences';
import { useFavorites } from '../../lib/favorites';
import { getSeenIds, addSeenId, clearSeenIds } from '../../lib/seen';
import { addRecipesToShoppingList, describeAdd } from '../../lib/shopping';
import { useAuth } from '../../lib/auth';
import { HEADER_TOP } from '../../lib/layout';
import { caloriesLabel } from '../../lib/nutrition';

const { width, height } = Dimensions.get('window');
const SWIPE_THRESHOLD = width * 0.25;

// Where the liked card takes off from. The deck sits centred in the space
// under the filter row, and a 320ms flight does not need the exact pixel —
// what has to be right is the destination, and that one is measured.
const FLIGHT_FROM = { x: width / 2, y: height * 0.42 };

export default function DiscoverScreen() {
  // Cook counts for the tiles, in one call rather than one per card.
  const [cooks, setCooks] = useState<Record<string, number>>({});
  // On focus, not on mount. Discover is a tab and stays mounted for the whole
  // session, so a cook count read once at startup never moved again — not even
  // after you cooked the recipe yourself.
  useFocusEffect(
    useCallback(() => { fetchCookCounts().then(setCooks).catch(() => {}); }, []),
  );
  const { addFavorite, favorites, loaded: favLoaded } = useFavorites();
  const { isGuest } = useAuth();
  const [activeFilters, setActiveFilters] = useState<DietaryTag[]>([]);
  // Discover ignored the onboarding answers entirely. Someone told us they eat
  // vegetarian, then opened this screen and swiped past meat until they thought
  // to set the filter themselves — every session, from scratch. The answers are
  // stored under the same ids these chips use (DIETS is DIETARY_TAGS), so the
  // only thing missing was reading them.
  //
  // A default, not a rule: the chips are right there, and clearing one holds
  // for the rest of the session. Applied once on mount rather than on every
  // focus, so a deliberate change does not get undone on the next tab switch.
  const prefsApplied = useRef(false);
  useEffect(() => {
    if (prefsApplied.current) return;
    loadPreferences()
      .then(({ prefs }) => {
        prefsApplied.current = true;
        const ids = new Set<string>(DIETARY_TAGS.map(t => t.id));
        // Filtered against the chip list rather than trusted: preferences are
        // stored as plain strings, and a diet that stops being a dietary tag
        // would otherwise become a filter no recipe can ever match, leaving an
        // empty deck with nothing on screen to explain it.
        const fromPrefs = (prefs.diets ?? []).filter((d): d is DietaryTag => ids.has(d));
        if (fromPrefs.length) setActiveFilters(fromPrefs);
      })
      .catch(() => { prefsApplied.current = true; });
  }, []);
  // Swiped in this session. `excluded` is a snapshot taken once when the screen
  // opens, so a card swiped since then is still in the deck — the old code only
  // stepped an index past it. That made changing a filter bring every swiped
  // card back, because the index went to 0 while the deck still held them.
  //
  // The deck is a queue now: the top card is always the first one, and swiping
  // removes it. There is no index to get out of step with the contents.
  const [swiped, setSwiped] = useState<Set<string>>(new Set());
  const [liked, setLiked] = useState<Recipe[]>([]);
  const [uploaded, setUploaded] = useState<Recipe[]>([]);
  // Ids to skip in the deck: already favorited or previously swiped. Captured as
  // a stable snapshot once favorites load, so the deck doesn't shift mid-session.
  const [excluded, setExcluded] = useState<Set<string> | null>(null);

  // Uploaded (creator) recipes appear first so fresh content can trend.
  useEffect(() => {
    fetchDbRecipes().then(setUploaded);
  }, []);

  useEffect(() => {
    if (!favLoaded || excluded) return;
    getSeenIds().then(seen => setExcluded(new Set([...seen, ...favorites.map(f => f.id)])));
  }, [favLoaded, favorites, excluded]);

  const deck = useMemo(() => {
    if (!excluded) return []; // still loading the exclusion snapshot
    // Paid recipes belong here too, marked with a lock.
    //
    // They used to be filtered out, on the reasoning that the deck is for
    // browsing rather than buying. The cost of that was invisible until App
    // Review went looking for a purchasable recipe in the one place the
    // review notes named, found none, and rejected the app under 2.1(b) —
    // the products worked, and nothing led anyone to them.
    //
    // A creator who sets a price is also the creator least likely to be
    // discovered, which made the old rule a quiet tax on exactly the people
    // the marketplace is for.
    const pool = [...uploaded, ...RECIPES].filter(
      r => !excluded.has(r.id) && !swiped.has(r.id),
    );
    if (activeFilters.length === 0) return pool;
    return pool.filter(r => activeFilters.every(tag => r.dietary.includes(tag)));
  }, [activeFilters, uploaded, excluded, swiped]);

  const position = useRef(new Animated.ValueXY()).current;

  // Live mirrors so the once-created PanResponder always reads the current card,
  // instead of the stale values captured on the first render.
  const deckRef = useRef(deck);
  deckRef.current = deck;
  const isGuestRef = useRef(isGuest);
  isGuestRef.current = isGuest;

  const toggleFilter = (tag: DietaryTag) => {
    setActiveFilters(prev =>
      prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]
    );
    // Only the drag offset. The deck itself no longer needs resetting: swiped
    // cards are gone from it, so whatever is at the front is genuinely the next
    // unseen recipe under the new filter.
    position.setValue({ x: 0, y: 0 });
  };

  const advance = (recipe: Recipe, direction: 'like' | 'skip') => {
    if (direction === 'like') {
      if (isGuest) {
        // Guests can swipe but likes aren't saved
        Alert.alert(
          'Sign in to save',
          'Create a free account to save recipes to your favorites.',
          [
            { text: 'Not now', style: 'cancel' },
            { text: 'Sign in', onPress: () => router.push('/login') },
          ]
        );
      } else {
        // A right-swipe saves the recipe to Inspiration
        addFavorite(recipe);
        setLiked(prev => [...prev, recipe]);
      }
    }
    // Remember this recipe so it won't reappear on a later visit.
    addSeenId(recipe.id);
    position.setValue({ x: 0, y: 0 });
    setSwiped(prev => new Set(prev).add(recipe.id));
  };

  // Push everything swiped in this session straight to the shopping list,
  // grouped by ingredient category / recipe on the Shopping screen.
  const addLikedToShoppingList = async () => {
    const result = await addRecipesToShoppingList(liked.map(recipe => ({ recipe })));
    if ('error' in result) {
      Alert.alert('Sign in required', 'Sign in to save your shopping list.', [
        { text: 'Not now', style: 'cancel' },
        { text: 'Sign in', onPress: () => router.push('/login') },
      ]);
      return;
    }
    Alert.alert(
      'Added to Shopping List! 🛒',
      `${liked.length} meals • ${describeAdd(result.added, result.merged, undefined, result)}` +
        (result.merged ? ` (${result.merged} merged)` : ''),
      [
        { text: 'Done', style: 'cancel' },
        { text: 'View List', onPress: () => router.push('/shopping') },
      ]
    );
  };

  const forceSwipe = (direction: 'like' | 'skip') => {
    // Guests can browse recipes but can't swipe — prompt sign-up, reset to first.
    if (isGuest) {
      Animated.spring(position, { toValue: { x: 0, y: 0 }, useNativeDriver: false }).start();
      router.push('/login');
      return;
    }
    const recipe = deckRef.current[0];
    if (!recipe) return;
    const x = direction === 'like' ? width * 1.5 : -width * 1.5;
    // Launched with the card, not after it. Waiting for the card to finish
    // leaving would read as two separate events; overlapping them is what
    // makes it one movement that ends in the heart.
    if (direction === 'like') flyToHeart(recipe.image);
    Animated.timing(position, {
      toValue: { x, y: 0 },
      duration: 220,
      useNativeDriver: false,
    }).start(() => advance(recipe, direction));
  };

  const resetPosition = () => {
    Animated.spring(position, {
      toValue: { x: 0, y: 0 },
      useNativeDriver: false,
    }).start();
  };

  const panResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 8,
      onPanResponderMove: (_, g) => {
        // Guests can't swipe — the card never moves for them.
        if (isGuestRef.current) return;
        position.setValue({ x: g.dx, y: g.dy });
      },
      onPanResponderRelease: (_, g) => {
        // Guests: swiping does nothing but prompt sign-up and reset to the first card.
        if (isGuestRef.current) {
          resetPosition();
          router.push('/login');
          return;
        }
        if (g.dx > SWIPE_THRESHOLD) forceSwipe('like');
        else if (g.dx < -SWIPE_THRESHOLD) forceSwipe('skip');
        else resetPosition();
      },
    })
  ).current;

  // A nudge on the way in: the card leans right, back past centre, and
  // settles. It runs through `position`, the same value a finger drives, so
  // the rotation and the LIKE/SKIP overlays come along by themselves — it
  // looks like the start of a real swipe rather than a decoration.
  //
  // Every time Discover is opened, not once per app launch.
  //
  // It used to sit behind a `nudged` ref that was set on first run. Discover
  // is a tab, so it mounts once and stays mounted — the guard meant the hint
  // played on the first launch of the day and never again, however often you
  // came back to the screen. useFocusEffect is what "opened the screen"
  // actually means for a tab.
  //
  // It also waits for a card. The old version fired 700ms after mount whether
  // or not the deck had loaded, so on a cold start it animated an empty space
  // and taught nobody anything.
  const fingerOpacity = useRef(new Animated.Value(0)).current;
  const deckReady = deck.length > 0;

  useFocusEffect(
    useCallback(() => {
      if (isGuest || !deckReady) return;
      let cancelled = false;
      const t = setTimeout(() => {
        if (cancelled) return;
        // The finger rides the same `position` value the card does, so the
        // two can never drift apart — it fades in before the move and out
        // after it, which is the only part that is its own animation.
        //
        // Both JS-driven, deliberately. `position` cannot go native (the deck
        // reads its value during the gesture), and one view may not mix a
        // native-driven opacity with a JS-driven transform — the node gets
        // handed to the native driver and the JS side then throws on it.
        Animated.sequence([
          Animated.timing(fingerOpacity, { toValue: 1, duration: 160, useNativeDriver: false }),
          Animated.delay(60),
        ]).start();
        Animated.sequence([
          Animated.timing(position, { toValue: { x: 46, y: 0 }, duration: 420, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
          Animated.timing(position, { toValue: { x: -34, y: 0 }, duration: 380, easing: Easing.inOut(Easing.cubic), useNativeDriver: false }),
          Animated.spring(position, { toValue: { x: 0, y: 0 }, friction: 5, useNativeDriver: false }),
        ]).start(() => {
          Animated.timing(fingerOpacity, { toValue: 0, duration: 220, useNativeDriver: false }).start();
        });
      }, 450);
      return () => {
        cancelled = true;
        clearTimeout(t);
        // Leaving mid-hint must not strand the card off-centre or the finger
        // on screen: the next card would start crooked.
        fingerOpacity.setValue(0);
        position.setValue({ x: 0, y: 0 });
      };
    }, [isGuest, deckReady]),
  );

  // ── The liked card flying into the heart ─────────────────────────────────
  //
  // The badge at the top right already exists and already counts. What was
  // missing is the line between the two: a right-swipe saved the recipe and
  // the number changed, with nothing connecting the gesture to the place it
  // went. The destination is measured from the badge itself rather than
  // guessed, so it stays right when the header changes.
  type Box = { x: number; y: number; width: number; height: number };
  const [heartBox, setHeartBox] = useState<Box | null>(null);
  // The same value as a ref, and not a duplicate for its own sake.
  //
  // panResponder is built once inside useRef, so it holds the closure of the
  // first render for the life of the screen — the reason deckRef exists a few
  // lines up. heartBox is null on that first render, because onLayout only
  // fires afterwards, so a swipe-driven flyToHeart read null forever and
  // returned without animating anything. The buttons at the bottom worked,
  // since JSX re-reads every render; the gesture never did.
  const heartBoxRef = useRef<Box | null>(null);
  const rememberHeart = (b: Box) => { heartBoxRef.current = b; setHeartBox(b); };
  const [flyingImage, setFlyingImage] = useState<string | null>(null);
  const flight = useRef(new Animated.Value(0)).current;
  const heartPulse = useRef(new Animated.Value(1)).current;

  const flyToHeart = (image?: string) => {
    // Read through the ref, never the state: see the note on heartBoxRef.
    if (!image || !heartBoxRef.current) return;
    setFlyingImage(image);
    flight.setValue(0);
    Animated.timing(flight, {
      toValue: 1,
      duration: 460, // slow enough to follow with your eye
      easing: Easing.in(Easing.cubic), // gathers speed as it arrives
      useNativeDriver: true,
    }).start(() => {
      setFlyingImage(null);
      Animated.sequence([
        // Big enough to catch the eye on a badge this small. 1.35 was chosen
        // for a card and looked like a rendering wobble up here.
        Animated.spring(heartPulse, { toValue: 1.5, friction: 3, useNativeDriver: true }),
        Animated.spring(heartPulse, { toValue: 1, friction: 4, useNativeDriver: true }),
      ]).start();
    });
  };

  const heartTarget = {
    x: (heartBox?.x ?? width - 80) + (heartBox?.width ?? 60) / 2,
    y: (heartBox?.y ?? HEADER_TOP) + (heartBox?.height ?? 30) / 2,
  };

  const rotate = position.x.interpolate({
    inputRange: [-width / 2, 0, width / 2],
    outputRange: ['-8deg', '0deg', '8deg'],
    extrapolate: 'clamp',
  });
  const likeOpacity = position.x.interpolate({
    inputRange: [0, SWIPE_THRESHOLD],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });
  const skipOpacity = position.x.interpolate({
    inputRange: [-SWIPE_THRESHOLD, 0],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });

  const restart = () => {
    // Bring every recipe back (except ones you've already favorited).
    clearSeenIds();
    setExcluded(new Set(favorites.map(f => f.id)));
    position.setValue({ x: 0, y: 0 });
    setSwiped(new Set());
    setLiked([]);
  };

  const deckDone = deck.length === 0;

  return (
    <View style={styles.container}>
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.backButton} />
        <Text style={styles.headerTitle}>Discover</Text>
        <TouchableOpacity
          style={styles.likedBadge}
          onPress={() => router.push('/favorites')}
          // Measured rather than assumed: this is where a liked card flies to,
          // and onLayout on a direct child of the header reports coordinates
          // in the same space the flying view is positioned in.
          onLayout={e => rememberHeart(e.nativeEvent.layout)}
        >
          <Animated.Text style={[styles.likedBadgeText, { transform: [{ scale: heartPulse }] }]}>
            ❤️ {favorites.length}
          </Animated.Text>
        </TouchableOpacity>
      </View>

      {/* Pre-filters */}
      <View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          {DIETARY_TAGS.map(tag => {
            const active = activeFilters.includes(tag.id);
            return (
              <TouchableOpacity
                key={tag.id}
                style={[styles.filterChip, active && styles.filterChipActive]}
                onPress={() => toggleFilter(tag.id)}
              >
                <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>
                  {tag.icon} {tag.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      {/* Card area */}
      <View style={styles.cardArea}>
        {!excluded ? (
          <View style={styles.emptyState}>
            <ActivityIndicator size="large" color="#F2701E" />
          </View>
        ) : deck.length === 0 ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyIcon}>🔍</Text>
            <Text style={styles.emptyText}>No recipes match these filters</Text>
            <Text style={styles.emptySubtext}>Try removing a filter above</Text>
          </View>
        ) : deckDone ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyIcon}>🎉</Text>
            <Text style={styles.emptyText}>That's everyone!</Text>
            <Text style={styles.emptySubtext}>
              {liked.length > 0
                ? `${liked.length} ${liked.length === 1 ? 'recipe' : 'recipes'} saved to Inspiration`
                : 'No matches this time'}
            </Text>
            {liked.length > 0 && (
              <>
                <TouchableOpacity style={styles.primaryButton} onPress={() => router.push('/favorites')}>
                  <Text style={styles.primaryButtonText}>✨ View Inspiration</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.secondaryButton} onPress={addLikedToShoppingList}>
                  <Text style={styles.secondaryButtonText}>🛒 Add to Shopping List</Text>
                </TouchableOpacity>
              </>
            )}
            <TouchableOpacity style={styles.secondaryButton} onPress={restart}>
              <Text style={styles.secondaryButtonText}>↻ Start over</Text>
            </TouchableOpacity>
          </View>
        ) : (
          // Render the next card behind, and the active card on top.
          deck
            .map((recipe, i) => {
              if (i > 1) return null;
              const isTop = i === 0;

              const cardStyle = isTop
                ? {
                    transform: [
                      { translateX: position.x },
                      { translateY: position.y },
                      { rotate },
                    ],
                  }
                : { transform: [{ scale: 0.95 }], top: 10 };

              return (
                <Animated.View
                  key={recipe.id}
                  style={[styles.card, cardStyle, !isTop && styles.cardBehind]}
                  {...(isTop ? panResponder.panHandlers : {})}
                >
                  {/* The photo opens the recipe.
                      Tapping and swiping share this area without fighting:
                      panResponder only claims the gesture once a finger has
                      travelled more than 8px sideways, so a tap is never
                      taken from the button, and a drag that begins on the
                      photo cancels the press the moment it becomes a swipe.
                      Only the top card: tapping one of the cards behind it
                      would open a recipe the reader cannot see. */}
                  <TouchableOpacity
                    style={styles.cardImage}
                    activeOpacity={0.92}
                    disabled={!isTop}
                    onPress={() => router.push(`/recipe/${recipe.id}`)}
                  >
                    <Image source={{ uri: recipe.image }} style={styles.cardImageFill} />
                  </TouchableOpacity>
                  {/* Decoration, and it covered the photo exactly — absolute,
                      full width, the same 55% height. Without this it ate
                      every tap meant for the picture underneath. */}
                  <View style={styles.cardOverlay} pointerEvents="none" />

                  {isTop && (
                    <>
                      {/* Both sit over the photo at zIndex 10 and are purely
                          a readout of the gesture — invisible at rest, but a
                          View is still a View, and an invisible one swallows
                          taps just as well as a visible one. */}
                      <Animated.View
                        pointerEvents="none"
                        style={[styles.stampBase, styles.likeStamp, { opacity: likeOpacity }]}
                      >
                        <Text style={styles.likeStampText}>LIKE</Text>
                      </Animated.View>
                      <Animated.View
                        pointerEvents="none"
                        style={[styles.stampBase, styles.skipStamp, { opacity: skipOpacity }]}
                      >
                        <Text style={styles.skipStampText}>SKIP</Text>
                      </Animated.View>
                    </>
                  )}

                  <ScrollView style={styles.cardContent} showsVerticalScrollIndicator={false}>
                    <TouchableOpacity 
                      style={styles.influencerRow}
                      onPress={() => router.push(`/creator/${recipe.influencer.id || recipe.influencer.handle.replace('@', '')}`)}
                    >
                      <Avatar uri={recipe.influencer.avatar} name={recipe.influencer.name} size={28} />
                      <View>
                        <Text style={styles.influencerName}>{recipe.influencer.name}</Text>
                        <Text style={styles.influencerHandle}>{recipe.influencer.handle}</Text>
                      </View>
                      <Text style={styles.viewProfileArrow}>›</Text>
                    </TouchableOpacity>
                    <View style={styles.titleRow}>
                      <Text style={[styles.cardTitle, styles.titleFlex]} numberOfLines={2}>
                        {recipe.title}
                      </Text>
                      {recipe.isPaid && (
                        <View style={styles.lockBadge}>
                          <Text style={styles.lockBadgeText}>🔒</Text>
                        </View>
                      )}
                    </View>
                    <EngagementRow engagement={{ cooked: cooks[recipe.id] ?? 0, liked: 0, favorited: 0, saved: 0 }} size="sm" />
                    <View style={styles.cardMeta}>
                      <Text style={styles.cardMetaText}>⏱ {recipe.prepTime + recipe.cookTime} min</Text>
                      <Text style={styles.cardMetaText}>📊 {recipe.difficulty}</Text>
                      {caloriesLabel(recipe) && (
                        <Text style={styles.cardMetaText}>🔥 {caloriesLabel(recipe)}</Text>
                      )}
                      {recipe.cost > 0 && recipe.servings > 0 && (
                        <Text style={styles.cardMetaText}>
                          💰 ${(recipe.cost / recipe.servings).toFixed(2)}/serving
                        </Text>
                      )}
                    </View>

                    {/* Categories the recipe carries but never showed: how
                        hard it is and whether children will eat it are what
                        people sort on, and they were sitting unused on the
                        record. */}
                    <View style={styles.tagRow}>
                      {recipe.kidApproved && (
                        <View style={styles.tagBadge}>
                          <Text style={styles.tagBadgeText}>👶 Kid approved</Text>
                        </View>
                      )}
                      {recipe.prepTime + recipe.cookTime <= 20 && (
                        <View style={styles.tagBadge}>
                          <Text style={styles.tagBadgeText}>⚡ Quick</Text>
                        </View>
                      )}
                      {recipe.dietary.map(tag => {
                        const meta = DIETARY_TAGS.find(t => t.id === tag);
                        return (
                          <View key={tag} style={styles.tagBadge}>
                            <Text style={styles.tagBadgeText}>
                              {meta?.icon} {meta?.label}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                    <Text style={styles.cardDescription}>{recipe.description}</Text>
                    <TouchableOpacity
                      style={styles.viewRecipeLink}
                      onPress={() => router.push(`/recipe/${recipe.id}`)}
                    >
                      <Text style={styles.viewRecipeLinkText}>View full recipe →</Text>
                    </TouchableOpacity>
                  </ScrollView>
                </Animated.View>
              );
            })
            .reverse()
        )}
      </View>

      {/* Action buttons */}
      {!deckDone && deck.length > 0 && (
        <View style={styles.actions}>
          <TouchableOpacity
            style={[styles.actionButton, styles.skipButton]}
            onPress={() => forceSwipe('skip')}
          >
            <Text style={styles.skipButtonIcon}>✕</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.actionButton, styles.infoButton]}
            onPress={() => router.push(`/recipe/${deck[0].id}`)}
          >
            <Text style={styles.infoButtonIcon}>ℹ︎</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.actionButton, styles.likeButton]}
            onPress={() => forceSwipe('like')}
          >
            <Text style={styles.likeButtonIcon}>❤</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* The hint finger. pointerEvents none throughout: it is a drawing of a
          gesture, and it must never eat the real one it is teaching. */}
      {!deckDone && deck.length > 0 && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.hintFinger,
            { opacity: fingerOpacity, transform: [{ translateX: position.x }] },
          ]}
        >
          <Text style={styles.hintFingerIcon}>👆</Text>
          <Text style={styles.hintFingerTitle}>Swipe the card</Text>
          <View style={styles.hintFingerLegend}>
            <Text style={styles.hintFingerSide}>← ✕ skip</Text>
            <Text style={styles.hintFingerSide}>save ❤ →</Text>
          </View>
        </Animated.View>
      )}

      {/* The liked card on its way to the badge. Rendered last so it passes
          over everything, and unmounted the moment it lands. */}
      {flyingImage && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.flyer,
            {
              opacity: flight.interpolate({ inputRange: [0, 0.75, 1], outputRange: [0.95, 0.9, 0] }),
              transform: [
                { translateX: flight.interpolate({ inputRange: [0, 1], outputRange: [FLIGHT_FROM.x - 44, heartTarget.x - 44] }) },
                { translateY: flight.interpolate({ inputRange: [0, 1], outputRange: [FLIGHT_FROM.y - 44, heartTarget.y - 44] }) },
                { scale: flight.interpolate({ inputRange: [0, 1], outputRange: [1, 0.18] }) },
                { rotate: flight.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '14deg'] }) },
              ],
            },
          ]}
        >
          <Image source={{ uri: flyingImage }} style={styles.flyerImage} contentFit="cover" />
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0E1A2B' },

  // Sits low over the card, where a thumb actually is, rather than over the
  // photo it is asking you to judge.
  hintFinger: {
    position: 'absolute',
    alignSelf: 'center',
    bottom: height * 0.19,
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 22,
    paddingVertical: 16,
    borderRadius: 24,
    backgroundColor: 'rgba(14, 26, 43, 0.86)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  hintFingerIcon: { fontSize: 46 },
  hintFingerTitle: { fontSize: 16, color: '#FFFFFF', fontWeight: '800', letterSpacing: 0.2 },
  // Both directions side by side, in the order they sit on screen, so the
  // legend reads as a map of the gesture rather than a list of two options.
  hintFingerLegend: { flexDirection: 'row', gap: 18, marginTop: 2 },
  hintFingerSide: { fontSize: 13, color: 'rgba(255, 255, 255, 0.82)', fontWeight: '600' },

  flyer: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: 88,
    height: 88,
    borderRadius: 20,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  flyerImage: { width: '100%', height: '100%' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingTop: HEADER_TOP, paddingBottom: 12 },
  backButton: { width: 70 },
  backText: { fontSize: 16, color: '#F2701E', fontWeight: '600' },
  headerTitle: { fontFamily: 'Anton_400Regular', fontSize: 20, color: '#FFFFFF', letterSpacing: 0.3 },
  likedBadge: { backgroundColor: 'rgba(255,255,255,0.12)', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, minWidth: 56, alignItems: 'center' },
  likedBadgeText: { fontSize: 14, fontWeight: '600', color: '#FFFFFF' },
  filterRow: { paddingHorizontal: 16, paddingVertical: 8, gap: 8 },
  filterChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, backgroundColor: 'transparent', marginRight: 8, borderWidth: 1, borderColor: 'rgba(255,255,255,0.28)' },
  filterChipActive: { backgroundColor: '#F2701E', borderColor: '#F2701E' },
  filterChipText: { fontSize: 13, color: 'rgba(255,255,255,0.82)', fontWeight: '500' },
  filterChipTextActive: { color: '#FFF', fontWeight: '600' },
  cardArea: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  card: { position: 'absolute', width: width - 32, height: '92%', borderRadius: 24, backgroundColor: '#16263C', overflow: 'hidden', shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.15, shadowRadius: 12, elevation: 6 },
  cardBehind: { alignSelf: 'center' },
  // The 55% now lives on the button; the photo fills it. Leaving the
  // percentage on the image would have measured it against a wrapper with no
  // height of its own, and the picture would have collapsed to nothing.
  cardImage: { width: '100%', height: '55%' },
  cardImageFill: { width: '100%', height: '100%' },
  cardOverlay: { position: 'absolute', top: 0, left: 0, right: 0, height: '55%', backgroundColor: 'rgba(0,0,0,0.08)' },
  cardContent: { padding: 20 },
  influencerRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  influencerAvatar: { width: 28, height: 28, borderRadius: 14, marginRight: 8 },
  influencerName: { fontSize: 14, fontWeight: '600', color: '#FFFFFF' },
  influencerHandle: { fontSize: 12, color: '#F2701E', fontWeight: '500' },
  viewProfileArrow: { fontSize: 24, color: 'rgba(255,255,255,0.55)', marginLeft: 'auto', paddingLeft: 12 },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start' },
  titleFlex: { flex: 1 },
  // A lock, not a price. The figure on a card would be the creator's tier in
  // dollars, and the App Store charges in the reader's own currency — the
  // real number appears on the recipe page, which asks the store for it.
  lockBadge: {
    marginLeft: 8, marginTop: 2, paddingHorizontal: 8, paddingVertical: 4,
    borderRadius: 10, backgroundColor: 'rgba(242,112,30,0.16)',
  },
  lockBadgeText: { fontSize: 13 },
  cardTitle: { fontSize: 24, fontWeight: '800', color: '#FFFFFF', marginBottom: 10 },
  // Wraps. Four facts do not fit across a card this wide, so the cost — the
  // last one added and the one people asked for — was running off the edge
  // instead of dropping to a second line.
  cardMeta: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 6, marginBottom: 12 },
  cardMetaText: { fontSize: 13.5, color: '#FFFFFF', fontWeight: '600' },
  cardDescription: { fontSize: 15, color: '#FFFFFF', lineHeight: 22, marginBottom: 14 },
  tagRow: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: 14 },
  tagBadge: { backgroundColor: 'rgba(124,191,122,0.18)', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14, marginRight: 8, marginBottom: 8 },
  tagBadgeText: { fontSize: 12, color: '#8FD49B', fontWeight: '600' },
  viewRecipeLink: { paddingVertical: 8 },
  viewRecipeLinkText: { fontSize: 14, color: '#F2701E', fontWeight: '600' },
  stampBase: { position: 'absolute', top: 40, paddingHorizontal: 16, paddingVertical: 8, borderWidth: 4, borderRadius: 12, zIndex: 10 },
  likeStamp: { left: 24, borderColor: '#3C8D40', transform: [{ rotate: '-18deg' }] },
  likeStampText: { color: '#3C8D40', fontSize: 32, fontWeight: '800' },
  skipStamp: { right: 24, borderColor: '#E53935', transform: [{ rotate: '18deg' }] },
  skipStampText: { color: '#E53935', fontSize: 32, fontWeight: '800' },
  actions: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', paddingVertical: 16, paddingBottom: 32, gap: 20 },
  actionButton: { justifyContent: 'center', alignItems: 'center', backgroundColor: '#FFF', shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.1, shadowRadius: 6, elevation: 4 },
  skipButton: { width: 60, height: 60, borderRadius: 30 },
  skipButtonIcon: { fontSize: 28, color: '#E53935', fontWeight: '700' },
  infoButton: { width: 48, height: 48, borderRadius: 24, backgroundColor: '#16263C', borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.35)' },
  infoButtonIcon: { fontSize: 20, color: '#FFFFFF' },
  likeButton: { width: 60, height: 60, borderRadius: 30 },
  likeButtonIcon: { fontSize: 28, color: '#3C8D40' },
  emptyState: { alignItems: 'center', padding: 40 },
  emptyIcon: { fontSize: 64, marginBottom: 16 },
  emptyText: { fontSize: 20, fontWeight: '700', color: '#FFFFFF' },
  emptySubtext: { fontSize: 14, color: '#888', marginTop: 6, marginBottom: 20 },
  primaryButton: { backgroundColor: '#F2701E', paddingHorizontal: 24, paddingVertical: 16, borderRadius: 14, marginTop: 8 },
  primaryButtonText: { color: '#FFF', fontSize: 16, fontWeight: '700' },
  secondaryButton: { paddingHorizontal: 24, paddingVertical: 14, marginTop: 4 },
  secondaryButtonText: { color: '#888', fontSize: 15, fontWeight: '600' },
});
