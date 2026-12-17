// "Which meal of the day is this?" — optional, and it stays optional.
//
// One component for all three editors (creator upload, creator edit, the
// cookbook's own editor) so the question is worded and styled identically
// wherever it is asked. The planner reads the answer; nothing else does, and
// nothing breaks when it is left blank.
//
// Tapping the selected chip clears it. An optional field needs a way back to
// empty, and a separate "none" chip reads like a fifth kind of meal.
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { MEAL_SLOTS, MealSlot } from '../lib/mealSlots';

type Props = {
  value?: MealSlot;
  onChange: (next: MealSlot | undefined) => void;
  /** Hidden on the cookbook editor, where the help line would be noise. */
  hint?: string;
};

export default function MealSlotPicker({ value, onChange, hint }: Props) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>Meal {'  '}<Text style={styles.optional}>optional</Text></Text>
      <View style={styles.wrap}>
        {MEAL_SLOTS.map(slot => {
          const active = value === slot.id;
          return (
            <TouchableOpacity
              key={slot.id}
              style={[styles.chip, active && styles.chipActive]}
              onPress={() => onChange(active ? undefined : slot.id)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>
                {slot.icon} {slot.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { marginBottom: 20 },
  label: { fontSize: 14, fontWeight: '600', color: '#0D2B63', marginBottom: 8 },
  optional: { fontSize: 12, fontWeight: '500', color: '#8A94A6' },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 20,
    backgroundColor: '#F2F4F8',
    borderWidth: 1,
    borderColor: '#E2E6EE',
  },
  chipActive: { backgroundColor: '#0D2B63', borderColor: '#0D2B63' },
  chipText: { fontSize: 13, fontWeight: '600', color: '#44506B' },
  chipTextActive: { color: '#FFF' },
  hint: { fontSize: 12, color: '#8A94A6', marginTop: 8, lineHeight: 17 },
});
