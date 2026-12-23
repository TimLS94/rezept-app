// Cooks, likes and saves, as a row of small stats.
//
// This was three words joined by dots — "3 cooks · 5 likes · 2 saves" — which
// reads as a caption rather than a number, and put the least important figure
// in the same weight as the most important one. Cooking something is the
// expensive act: shopping, an evening, a kitchen. A like is a tap.
//
// So the number leads and the icon carries the meaning, and cooks come first.
// Zeroes are dropped rather than shown: a recipe nobody has cooked yet says
// nothing here, which is better than a row of noughts under something somebody
// spent an evening writing.
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { compactCount, type Engagement } from '../lib/engagement';

type Size = 'sm' | 'md';

export default function EngagementRow({
  engagement,
  size = 'md',
  align = 'left',
  showLikes = false,
}: {
  engagement: Engagement;
  size?: Size;
  /** Centred under a profile, left-aligned under a card. */
  align?: 'left' | 'center';
  /**
   * Add the like count beside the cooks.
   *
   * Off everywhere by default, for the reason below: on a card you are
   * scrolling past, a like competes with the number that actually means
   * something. A creator's own page is the exception, because there the
   * question is not "is this recipe worth my evening" but "is this person
   * worth following" — and for that, how many people liked their work is
   * part of the answer rather than noise next to it.
   */
  showLikes?: boolean;
}) {
  // Cooks only.
  //
  // This showed three figures — cooked, liked, saved — and the two extra ones
  // cost more than they gave. A like is a tap and a save is a bookmark; neither
  // says the recipe worked. Cooking it means somebody shopped for it and spent
  // an evening on it, and next to that number the other two only made it
  // smaller. Likes and saves are still counted and still on the profile totals;
  // they are just not what a recipe card is for.
  //
  // `liked`, not `favorited`. This read the favourite count until
  // supabase/recipe_likes.sql, which meant the private shelf somebody keeps was
  // being published here as applause they never gave.
  const cooks = engagement.cooked > 0;
  const likes = showLikes && engagement.liked > 0;
  // Still nothing rather than a row of noughts — now across both figures.
  if (!cooks && !likes) return null;

  const sm = size === 'sm';
  return (
    <View style={[s.row, { justifyContent: align === 'center' ? 'center' : 'flex-start' }]}>
      {cooks && (
        <View style={s.stat}>
          <Ionicons name="flame" size={sm ? 12 : 14} color="#C2410C" />
          <Text style={[s.count, sm && s.countSm]}>
            {compactCount(engagement.cooked)} {engagement.cooked === 1 ? 'cook' : 'cooks'}
          </Text>
        </View>
      )}
      {likes && (
        <View style={s.stat}>
          <Ionicons name="heart" size={sm ? 12 : 14} color="#BE123C" />
          {/* Second, always, and never alone in the eye: cooking something
              costs an evening and a shopping trip, liking it costs a tap.
              Same size, different weight of meaning, and the order says so. */}
          <Text style={[s.count, s.likeCount, sm && s.countSm]}>
            {compactCount(engagement.liked)} {engagement.liked === 1 ? 'like' : 'likes'}
          </Text>
        </View>
      )}
    </View>
  );
}


const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
  stat: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  count: { fontSize: 13, fontWeight: '700', color: '#C2410C' },
  likeCount: { color: '#BE123C' },
  countSm: { fontSize: 11 },
});
