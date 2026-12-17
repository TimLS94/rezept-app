import { useState } from 'react';
import CookingProgress, {
  estimateSeconds, estimateCaptionSeconds, REEL_STAGES, CAPTION_STAGES,
} from '../../components/CookingProgress';
import { FEATURES } from '../../lib/features';
import { isServiceNotice } from '../../lib/instagram';
import ServiceNotice from '../../components/ServiceNotice';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  TextInput,
  Image,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import NutritionFields from '../../components/NutritionFields';
import ChipMultiSelect from '../../components/ChipMultiSelect';
import EquipmentList, { cleanEquipment } from '../../components/EquipmentList';
import { explainDeniedPermission } from '../../lib/permissions';
import { useAuth, canUploadRecipes } from '../../lib/auth';
import { fetchInstagramWithFallback, isValidInstagramUrl, buildExtractionContent } from '../../lib/instagram';
import { getImportQuota, recordImport, quotaText } from '../../lib/importQuota';
import { extractRecipeWithAI, extractRecipeFromImages, extractRecipeFromVideoAudio, ExtractedRecipe } from '../../lib/openai';
import MealSlotPicker from '../../components/MealSlotPicker';
import { asMealSlot } from '../../lib/mealSlots';
import { createRecipe } from '../../lib/recipes';
import { uploadBase64Image, pickAndUploadImage, uploadImageFromUrl } from '../../lib/storage';
import { Ionicons } from '@expo/vector-icons';
import { DietaryTag, Ingredient, DIETARY_TAGS, CUISINES } from '../../data/recipes';
import { HEADER_TOP } from '../../lib/layout';

type Step = 'input' | 'extracting' | 'review' | 'saving';
type InputMode = 'url' | 'screenshot' | 'video' | 'text';

// A recipe's text can span several frames (ingredients + each step); Vision
// de-dupes across images, so allow a comfortable number.
const MAX_SCREENSHOTS = 10;

/**
 * A number for a text field, or nothing.
 *
 * These fields used String(value), and the model returns null for anything it
 * could not work out — so a recipe whose calories it could not judge arrived
 * with the literal word "null" sitting in the box, which a person then had to
 * delete before typing. null, undefined and 0 all mean "not filled in" here,
 * and all three should show the placeholder instead.
 */
const numText = (n: number | null | undefined): string => (n ? String(n) : '');

export default function ImportRecipeScreen() {
  const { role } = useAuth();
  // Set by the admin dashboard when importing on a creator's behalf. Carried
  // in the URL rather than held in a store, so the screen cannot be in
  // "drafting for someone" mode without that being visible in the route —
  // there is no way to arrive here and not know whose recipe this becomes.
  const params = useLocalSearchParams<{ for?: string; forName?: string }>();
  const draftFor = typeof params.for === 'string' && params.for ? params.for : undefined;
  const draftForName = typeof params.forName === 'string' ? params.forName : '';
  const [step, setStep] = useState<Step>('input');
  const [inputMode, setInputMode] = useState<InputMode>('url');
  const [url, setUrl] = useState('');
  const [manualText, setManualText] = useState('');
  const [screenshots, setScreenshots] = useState<string[]>([]); // base64 images
  const [screenshotUris, setScreenshotUris] = useState<string[]>([]); // for preview
  const [videoUri, setVideoUri] = useState<string | null>(null);
  const [thumbnailUrl, setThumbnailUrl] = useState('');
  const [recipe, setRecipe] = useState<ExtractedRecipe | null>(null);
  const [uploadingTitle, setUploadingTitle] = useState(false);

  const changeTitleImage = async () => {
    setUploadingTitle(true);
    const url = await pickAndUploadImage('recipes');
    setUploadingTitle(false);
    if (url) setThumbnailUrl(url);
  };
  const [error, setError] = useState('');

  const pickScreenshots = async () => {
    // This screen never asked, so a refused library permission looked like a
    // button that does nothing: launchImageLibraryAsync just returns canceled.
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      explainDeniedPermission(perm, 'to pick screenshots of the recipe');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      quality: 0.8,
      base64: true,
    });
    if (!result.canceled && result.assets.length > 0) {
      const newUris = result.assets.map(a => a.uri);
      const newBase64 = result.assets.map(a => a.base64 || '').filter(Boolean);
      setScreenshotUris(prev => [...prev, ...newUris].slice(0, MAX_SCREENSHOTS));
      setScreenshots(prev => [...prev, ...newBase64].slice(0, MAX_SCREENSHOTS));
    }
  };

  const removeScreenshot = (index: number) => {
    setScreenshotUris(prev => prev.filter((_, i) => i !== index));
    setScreenshots(prev => prev.filter((_, i) => i !== index));
  };

  const pickVideo = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      explainDeniedPermission(perm, 'to pick a video of the recipe');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['videos'],
      quality: 0.8,
    });
    if (!result.canceled && result.assets.length > 0) {
      setVideoUri(result.assets[0].uri);
    }
  };

  const handleImport = async () => {
    setError('');

    // Screenshot mode — Vision OCR from uploaded images.
    if (inputMode === 'screenshot') {
      if (screenshots.length === 0) {
        Alert.alert('No screenshots', 'Please add at least one screenshot');
        return;
      }
      setStep('extracting');
      const aiResult = await extractRecipeFromImages(screenshots);
      if (!aiResult.success) {
        setError(aiResult.error);
        setStep('input');
        return;
      }
      if (screenshotUris.length > 0) setThumbnailUrl(screenshotUris[0]);
      setRecipe(aiResult.recipe);
      setStep('review');
      return;
    }

    // Video mode — transcribe audio and extract recipe
    if (inputMode === 'video') {
      if (!videoUri) {
        Alert.alert('No video', 'Please select a video');
        return;
      }
      // Checked before the call is spent. Video imports booked no allowance at
      // all — only the per-day AI caps applied, so the weekly number existed
      // nowhere and the most expensive operation we run was the least
      // accounted for.
      const videoQuota = await getImportQuota('video');
      if (videoQuota.remaining <= 0) {
        setError(quotaText(videoQuota));
        return;
      }

      setStep('extracting');
      const aiResult = await extractRecipeFromVideoAudio(videoUri);
      if (!aiResult.success) {
        setError(aiResult.error);
        setStep('input');
        return;
      }
      // Booked only once a recipe actually came back. A transcription that
      // failed cost us the call but should not cost the creator their week.
      await recordImport('video');
      setRecipe(aiResult.recipe);
      setStep('review');
      return;
    }

    // Text mode — paste any recipe text, AI structures it into the app format.
    if (inputMode === 'text') {
      if (!manualText.trim()) {
        Alert.alert('Missing text', 'Please paste the recipe text');
        return;
      }
      setStep('extracting');
      const aiResult = await extractRecipeWithAI(manualText.trim());
      if (!aiResult.success) {
        setError(aiResult.error);
        setStep('input');
        return;
      }
      setRecipe(aiResult.recipe);
      setStep('review');
      return;
    }

    // URL mode — Instagram link.
    if (!url.trim()) {
      Alert.alert('Missing URL', 'Please paste an Instagram link');
      return;
    }

    if (!isValidInstagramUrl(url.trim())) {
      Alert.alert('Invalid URL', 'Please use a valid Instagram post, reel, or IGTV link');
      return;
    }

    // The weekly allowance is checked before an Instagram call is spent, not
    // after. This screen skipped it entirely, so a creator had no cap at all —
    // and the cap exists because every lookup spends one call from a shared
    // paid plan, not because we distrust the creator.
    const quota = await getImportQuota('instagram');
    if (quota.remaining <= 0) {
      setError(quotaText(quota));
      return;
    }

    setStep('extracting');

    // RapidAPI first, oEmbed only as a long shot afterwards.
    //
    // This called fetchInstagramContent — the oEmbed leg on its own. Instagram
    // answers that with an HTML page almost every time, which surfaced as
    // "Instagram API blocked. Please paste the recipe text manually", so the
    // screen looked broken and the paid scraper it should have been using was
    // never called at all. The cookbook's import had the right chain all along.
    const igResult = await fetchInstagramWithFallback(url.trim());

    if (!igResult.success) {
      setError(igResult.error);
      setStep('input');
      return;
    }

    // Booked only once the post actually came back. A lookup that failed cost
    // us nothing worth charging to the creator's week.
    await recordImport('instagram');

    if (igResult.content.thumbnailUrl) {
      // Shown straight away so the review step is not blank while the copy
      // runs; replaced by our own URL as soon as there is one.
      setThumbnailUrl(igResult.content.thumbnailUrl);
      // Instagram's thumbnail links are signed and expire within hours. Storing
      // the link meant the recipe looked right at import and lost its picture
      // for good a little later — 403 from the CDN, by which time it was
      // already in people's cookbooks. The picture is taken now, while the
      // link still works. A failure leaves the original in place rather than
      // losing the import over a photograph.
      uploadImageFromUrl(igResult.content.thumbnailUrl, 'recipes')
        .then(saved => { if (saved) setThumbnailUrl(saved); })
        .catch(() => {});
    }

    // Step 2: Extract recipe with AI
    const content = buildExtractionContent(igResult.content);

    if (!content.trim()) {
      setError('No content found in this post. Try a different link.');
      setStep('input');
      return;
    }

    const aiResult = await extractRecipeWithAI(content);

    if (!aiResult.success) {
      setError(aiResult.error);
      setStep('input');
      return;
    }

    setRecipe(aiResult.recipe);
    setStep('review');
  };

  const handleSave = async () => {
    if (!recipe) return;

    setStep('saving');

    // A screenshot thumbnail is a device-local file:// URI — upload it to Storage
    // so the recipe keeps a real hosted image. URL imports already have a remote
    // thumbnail; text imports fall back to a stock image.
    let image = 'https://images.unsplash.com/photo-1495521821757-a1efb6729352?w=800';
    if (screenshots.length > 0) {
      const hosted = await uploadBase64Image(screenshots[0], 'recipes');
      if (hosted) image = hosted;
    } else if (thumbnailUrl) {
      // Copied into our own storage, not hot-linked.
      //
      // The thumbnail URL belongs to Instagram or a video host and is a loan,
      // not an address. Twenty-nine recipes already in the catalogue point at
      // Instagram URLs that have since expired, and because only the final
      // URL was ever stored there is nothing left to re-fetch — the only
      // remedy on offer is re-importing or a new photo. uploadImageFromUrl
      // has existed the whole time; this path simply never called it.
      //
      // If the copy fails the original is still better than a stock photo,
      // so it is kept — a picture that works today beats one that never did.
      const hosted = await uploadImageFromUrl(thumbnailUrl, 'recipes');
      image = hosted || thumbnailUrl;
    }

    const result = await createRecipe({
      title: recipe.title,
      description: recipe.description,
      image,
      prepTime: recipe.prepTime,
      cookTime: recipe.cookTime,
      servings: recipe.servings,
      calories: recipe.calories,
      cost: recipe.cost ?? 0,
      difficulty: recipe.difficulty,
      dietary: recipe.dietary.filter(d => 
        ['healthy', 'high-protein', 'gluten-free', 'vegetarian', 'vegan', 'dairy-free'].includes(d)
      ) as DietaryTag[],
      ingredients: recipe.ingredients as Ingredient[],
      steps: recipe.steps,
      // Only as many timers as there are steps, and only where the model gave
      // one. A shorter array from the model must not shift timers onto the
      // wrong steps, so it is indexed rather than passed through.
      stepTimers: recipe.steps.map((_, i) => recipe.stepTimers?.[i] ?? null),
      nutrition: recipe.nutrition,
      cuisines: recipe.cuisines ?? undefined,
      equipment: cleanEquipment(recipe.equipment),
      mealSlot: asMealSlot(recipe.mealSlot),
    }, draftFor);

    if ('error' in result) {
      Alert.alert('Error', result.error);
      setStep('review');
      return;
    }

    if (draftFor) {
      // Deliberately a different ending. "Live" would be a lie, and the
      // person who imported it is the one person who cannot publish it.
      Alert.alert(
        'Draft saved',
        `${draftForName || 'The creator'} can now review it in their Studio, set a price and publish it. It is not visible to anyone else until they do.`,
        [{ text: 'Done', onPress: () => router.back() }],
      );
      return;
    }

    Alert.alert('Recipe Imported! 🎉', 'Your recipe is now live.', [
      { text: 'View Recipe', onPress: () => router.replace(`/recipe/${result.id}`) },
      { text: 'Import Another', onPress: () => {
        setStep('input');
        setUrl('');
        setManualText('');
        setScreenshots([]);
        setScreenshotUris([]);
        setRecipe(null);
        setThumbnailUrl('');
      }},
    ]);
  };

  // Access control
  if (!canUploadRecipes(role)) {
    return (
      <View style={styles.container}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => router.back()} style={styles.backButton}>
            <Text style={styles.backText}>← Back</Text>
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Import Recipe</Text>
          <View style={{ width: 60 }} />
        </View>
        <View style={styles.blockedState}>
          <Text style={styles.blockedIcon}>🔒</Text>
          <Text style={styles.blockedTitle}>Creators only</Text>
          <Text style={styles.blockedText}>
            Recipe imports are available for creator accounts.
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backButton}>
          <Text style={styles.backText}>← Back</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Import Recipe</Text>
        <View style={{ width: 60 }} />
      </View>

      <ScrollView style={styles.content} showsVerticalScrollIndicator={false}>
        {/* Input Step */}
        {step === 'input' && (
          <View style={styles.inputSection}>
            <View style={styles.heroBox}>
              <Text style={styles.heroIcon}>📱</Text>
              <Text style={styles.heroTitle}>Import a Recipe</Text>
              <Text style={styles.heroText}>
                From an Instagram link, screenshots, or just paste the text — AI turns it into a structured recipe.
              </Text>
            </View>

            {/* Mode Toggle */}
            <View style={styles.modeToggle}>
              {FEATURES.creatorInstagramImport && (
                <TouchableOpacity
                  style={[styles.modeButton, inputMode === 'url' && styles.modeButtonActive]}
                  onPress={() => setInputMode('url')}
                >
                  <Text style={[styles.modeButtonText, inputMode === 'url' && styles.modeButtonTextActive]}>
                    🔗 Instagram
                  </Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={[styles.modeButton, inputMode === 'screenshot' && styles.modeButtonActive]}
                onPress={() => setInputMode('screenshot')}
              >
                <Text style={[styles.modeButtonText, inputMode === 'screenshot' && styles.modeButtonTextActive]}>
                  📸 Photo
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modeButton, inputMode === 'video' && styles.modeButtonActive]}
                onPress={() => setInputMode('video')}
              >
                <Text style={[styles.modeButtonText, inputMode === 'video' && styles.modeButtonTextActive]}>
                  🎬 Video
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modeButton, inputMode === 'text' && styles.modeButtonActive]}
                onPress={() => setInputMode('text')}
              >
                <Text style={[styles.modeButtonText, inputMode === 'text' && styles.modeButtonTextActive]}>
                  📝 Text
                </Text>
              </TouchableOpacity>
            </View>

            {/* URL Mode */}
            {inputMode === 'url' && (
              <View style={styles.field}>
                <Text style={styles.label}>Instagram URL</Text>
                <TextInput
                  style={styles.input}
                  value={url}
                  onChangeText={setUrl}
                  placeholder="https://instagram.com/reel/..."
                  placeholderTextColor="#999"
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                />
              </View>
            )}

            {/* Screenshot Mode */}
            {inputMode === 'screenshot' && (
              <View style={styles.field}>
                <Text style={styles.label}>Screenshots (max {MAX_SCREENSHOTS})</Text>
                {screenshotUris.length > 0 && (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.screenshotRow}>
                    {screenshotUris.map((uri, index) => (
                      <View key={index} style={styles.screenshotPreview}>
                        <Image source={{ uri }} style={styles.screenshotImage} />
                        <TouchableOpacity style={styles.removeScreenshot} onPress={() => removeScreenshot(index)}>
                          <Text style={styles.removeScreenshotText}>×</Text>
                        </TouchableOpacity>
                      </View>
                    ))}
                  </ScrollView>
                )}
                <TouchableOpacity
                  style={styles.uploadButton}
                  onPress={pickScreenshots}
                  disabled={screenshots.length >= MAX_SCREENSHOTS}
                >
                  <Text style={styles.uploadButtonText}>
                    {screenshots.length === 0 ? '📸 Add Screenshots' : '+ Add More'}
                  </Text>
                </TouchableOpacity>
                <Text style={styles.screenshotHint}>
                  Upload recipe screenshots. AI reads ingredients and steps from the images.
                </Text>
              </View>
            )}

            {/* Video Mode */}
            {inputMode === 'video' && (
              <View style={styles.field}>
                <Text style={styles.label}>Recipe Video</Text>
                {videoUri ? (
                  <View style={styles.videoPreview}>
                    <View style={styles.videoPlaceholder}>
                      <Text style={styles.videoPlaceholderIcon}>🎬</Text>
                      <Text style={styles.videoPlaceholderText}>Video selected</Text>
                    </View>
                    <TouchableOpacity style={styles.removeVideo} onPress={() => setVideoUri(null)}>
                      <Text style={styles.removeVideoText}>× Remove</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <TouchableOpacity style={styles.uploadButton} onPress={pickVideo}>
                    <Text style={styles.uploadButtonText}>🎬 Select Video</Text>
                  </TouchableOpacity>
                )}
                <Text style={styles.screenshotHint}>
                  Upload a cooking video. AI transcribes the audio and extracts the recipe.
                </Text>
              </View>
            )}

            {/* Text Mode */}
            {inputMode === 'text' && (
              <View style={styles.field}>
                <Text style={styles.label}>Recipe text</Text>
                <TextInput
                  style={[styles.input, styles.textArea]}
                  value={manualText}
                  onChangeText={setManualText}
                  placeholder={"Paste any recipe text here — a caption, notes, a website copy…\n\nAI will turn it into a structured recipe (title, ingredients with amounts, steps, tags)."}
                  placeholderTextColor="#999"
                  multiline
                  numberOfLines={12}
                  textAlignVertical="top"
                />
              </View>
            )}

            {error ? (
              isServiceNotice(error) ? (
                <ServiceNotice
                  title="Instagram links are down right now"
                  body={"The service we read Instagram posts through can't reach Instagram at the moment. "
                      + "It's not your post and it's not your account — we're watching it, and it usually "
                      + "comes back on its own."}
                  action="A screenshot works just as well — pick Gallery or Camera above."
                />
              ) : (
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>⚠️ {error}</Text>
                </View>
              )
            ) : null}

            <TouchableOpacity style={styles.primaryButton} onPress={handleImport}>
              <Text style={styles.primaryButtonText}>Extract Recipe</Text>
            </TouchableOpacity>

            {inputMode === 'url' && (
              <View style={styles.supportedBox}>
                <Text style={styles.supportedTitle}>Supported links:</Text>
                <Text style={styles.supportedText}>• Instagram Posts (/p/...)</Text>
                <Text style={styles.supportedText}>• Instagram Reels (/reel/...)</Text>
                <Text style={styles.supportedText}>• IGTV Videos (/tv/...)</Text>
              </View>
            )}
          </View>
        )}

        {/* Extracting Step */}
        {step === 'extracting' && (
          <View style={styles.loadingSection}>
            <ActivityIndicator size="large" color="#F2701E" />
            <Text style={styles.loadingTitle}>
              {inputMode === 'video' ? 'Watching the video…' : 'Extracting Recipe...'}
            </Text>
            <Text style={styles.loadingText}>
              {inputMode === 'video'
                ? 'Reading the caption, the text on screen and what is said — all together.'
                : 'Reading the post and turning it into something you can cook from.'}
            </Text>

            {/* This screen is where 200 recipes get uploaded, one after
                another, so it is the spinner someone sits in front of most. A
                bare one says nothing about whether to keep waiting. */}
            <CookingProgress
              seconds={inputMode === 'video' ? estimateSeconds(undefined) : estimateCaptionSeconds()}
              stages={inputMode === 'video' ? REEL_STAGES : CAPTION_STAGES}
            />
            {thumbnailUrl ? (
              <Image source={{ uri: thumbnailUrl }} style={styles.thumbnail} />
            ) : null}
          </View>
        )}

        {/* Review Step */}
        {step === 'review' && recipe && (
          <View style={styles.reviewSection}>
            <View style={styles.successBadge}>
              <Text style={styles.successText}>✓ Recipe extracted — edit if needed</Text>
            </View>

            <View style={styles.titleImageWrap}>
              {thumbnailUrl ? (
                <Image source={{ uri: thumbnailUrl }} style={styles.previewImage} />
              ) : (
                <View style={[styles.previewImage, styles.titleImageEmpty]}>
                  <Ionicons name="image-outline" size={32} color="#BBB" />
                </View>
              )}
              <TouchableOpacity style={styles.changePhotoBtn} onPress={changeTitleImage} disabled={uploadingTitle}>
                <Ionicons name="camera" size={16} color="#FFF" />
                <Text style={styles.changePhotoText}>
                  {uploadingTitle ? 'Uploading…' : (thumbnailUrl ? 'Change title photo' : 'Add title photo')}
                </Text>
              </TouchableOpacity>
            </View>

            <View style={styles.reviewCard}>
              <Text style={styles.editLabel}>Title</Text>
              <TextInput
                style={styles.editInput}
                value={recipe.title}
                onChangeText={(t) => setRecipe({ ...recipe, title: t })}
                placeholder="Recipe name"
              />
              <Text style={styles.editLabel}>Description</Text>
              <TextInput
                style={[styles.editInput, styles.editTextArea]}
                value={recipe.description}
                onChangeText={(t) => setRecipe({ ...recipe, description: t })}
                placeholder="Short description"
                multiline
              />

              {/* Four fields, not five. Calories used to sit here as well as in
                  the nutrition card below, so the screen asked for the same
                  number twice and showed two different answers for it.
                  It belongs with the macros; this row is about the recipe.

                  Labels sit under the fields and read "Prep · min" rather than
                  "Prep (min)" on two lines — the wrap is what pushed the first
                  two inputs lower than the rest. Same shape as NutritionFields
                  uses, so the two blocks line up. */}
              <View style={styles.metaEditRow}>
                <View style={styles.metaEditItem}>
                  <TextInput
                    style={styles.editInputSmall}
                    value={numText(recipe.prepTime)}
                    onChangeText={(t) => setRecipe({ ...recipe, prepTime: parseInt(t) || 0 })}
                    placeholder="0"
                    placeholderTextColor="#BBB"
                    keyboardType="numeric"
                  />
                  <Text style={styles.metaEditLabel}>Prep · min</Text>
                </View>
                <View style={styles.metaEditItem}>
                  <TextInput
                    style={styles.editInputSmall}
                    value={numText(recipe.cookTime)}
                    onChangeText={(t) => setRecipe({ ...recipe, cookTime: parseInt(t) || 0 })}
                    placeholder="0"
                    placeholderTextColor="#BBB"
                    keyboardType="numeric"
                  />
                  <Text style={styles.metaEditLabel}>Cook · min</Text>
                </View>
                <View style={styles.metaEditItem}>
                  <TextInput
                    style={styles.editInputSmall}
                    value={numText(recipe.servings)}
                    onChangeText={(t) => setRecipe({ ...recipe, servings: parseInt(t) || 4 })}
                    placeholder="4"
                    placeholderTextColor="#BBB"
                    keyboardType="numeric"
                  />
                  <Text style={styles.metaEditLabel}>Servings</Text>
                </View>
                {/* Cost was hardcoded to zero here, so a creator who imported
                    a recipe published it with no price on the ingredients —
                    while the same creator filling the form by hand could set
                    one. The app shows cost per serving in three places, and
                    all three were blank for imported recipes. */}
                <View style={styles.metaEditItem}>
                  <TextInput
                    style={styles.editInputSmall}
                    value={numText(recipe.cost)}
                    onChangeText={(t) =>
                      setRecipe({ ...recipe, cost: parseFloat(t.replace(',', '.')) || 0 })
                    }
                    placeholder="0"
                    placeholderTextColor="#BBB"
                    keyboardType="numeric"
                  />
                  <Text style={styles.metaEditLabel}>Cost · $</Text>
                </View>
              </View>

              <Text style={styles.editLabel}>Dietary tags <Text style={styles.editHint}>· AI-suggested, tap to change</Text></Text>
              <View style={styles.tagPickRow}>
                {DIETARY_TAGS.map(tag => {
                  const active = recipe.dietary.includes(tag.id);
                  return (
                    <TouchableOpacity
                      key={tag.id}
                      style={[styles.tagPick, active && styles.tagPickActive]}
                      onPress={() => setRecipe({
                        ...recipe,
                        dietary: active ? recipe.dietary.filter(d => d !== tag.id) : [...recipe.dietary, tag.id],
                      })}
                    >
                      <Text style={[styles.tagPickText, active && styles.tagPickTextActive]}>{tag.icon} {tag.label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            {/* Filled in before publishing, not after. Every one of these recipes
                passes through this screen, and sending someone back into the editor
                afterwards is how the fields stayed empty in the first place. */}
            <View style={styles.section}>
              <NutritionFields
                value={{ calories: recipe.calories, nutrition: recipe.nutrition }}
                ingredients={recipe.ingredients}
                servings={recipe.servings}
                onChange={v => setRecipe({ ...recipe, calories: v.calories, nutrition: v.nutrition })}
              />
            </View>

            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Cuisine & equipment</Text>
              <Text style={styles.equipHint}>Cuisine — pick one, or two for fusion</Text>
              <ChipMultiSelect
                options={CUISINES}
                value={recipe.cuisines}
                onChange={v => setRecipe({ ...recipe, cuisines: v })}
              />
              <Text style={[styles.equipHint, { marginTop: 14 }]}>Equipment</Text>
              <EquipmentList
                value={recipe.equipment}
                onChange={v => setRecipe({ ...recipe, equipment: v })}
              />
              <MealSlotPicker
                value={asMealSlot(recipe.mealSlot)}
                onChange={v => setRecipe({ ...recipe, mealSlot: v ?? null })}
                hint="Used by the weekly planner. The import fills this in when the source says."
              />
            </View>
            <View style={styles.section}>
              <View style={styles.sectionHeader}>
                <Text style={styles.sectionTitle}>
                  Ingredients ({recipe.ingredients.length})
                </Text>
                <TouchableOpacity onPress={() => setRecipe({
                  ...recipe,
                  ingredients: [...recipe.ingredients, { name: '', amount: 1, unit: 'piece', category: 'other' }]
                })}>
                  <Text style={styles.addLink}>+ Add</Text>
                </TouchableOpacity>
              </View>
              {recipe.ingredients.map((ing, i) => (
                <View key={i} style={styles.ingredientEditRow}>
                  <TextInput
                    style={styles.ingredientAmountInput}
                    value={numText(ing.amount)}
                    onChangeText={(t) => {
                      const updated = [...recipe.ingredients];
                      updated[i] = { ...ing, amount: parseFloat(t) || 0 };
                      setRecipe({ ...recipe, ingredients: updated });
                    }}
                    keyboardType="numeric"
                  />
                  <TextInput
                    style={styles.ingredientUnitInput}
                    value={ing.unit}
                    onChangeText={(t) => {
                      const updated = [...recipe.ingredients];
                      updated[i] = { ...ing, unit: t };
                      setRecipe({ ...recipe, ingredients: updated });
                    }}
                  />
                  <TextInput
                    style={styles.ingredientNameInput}
                    value={ing.name}
                    onChangeText={(t) => {
                      const updated = [...recipe.ingredients];
                      updated[i] = { ...ing, name: t };
                      setRecipe({ ...recipe, ingredients: updated });
                    }}
                    placeholder="Ingredient"
                  />
                  <TouchableOpacity onPress={() => {
                    const updated = recipe.ingredients.filter((_, idx) => idx !== i);
                    setRecipe({ ...recipe, ingredients: updated });
                  }}>
                    <Text style={styles.removeIngredient}>×</Text>
                  </TouchableOpacity>
                </View>
              ))}
            </View>

            <View style={styles.section}>
              <View style={styles.sectionHeader}>
                <Text style={styles.sectionTitle}>
                  Steps ({recipe.steps.length})
                </Text>
                <TouchableOpacity onPress={() => setRecipe({
                  ...recipe,
                  steps: [...recipe.steps, '']
                })}>
                  <Text style={styles.addLink}>+ Add</Text>
                </TouchableOpacity>
              </View>
              {recipe.steps.map((stepText, i) => (
                <View key={i} style={styles.stepEditRow}>
                  <View style={styles.stepNumber}>
                    <Text style={styles.stepNumberText}>{i + 1}</Text>
                  </View>
                  <TextInput
                    style={styles.stepEditInput}
                    value={stepText}
                    onChangeText={(t) => {
                      const updated = [...recipe.steps];
                      updated[i] = t;
                      setRecipe({ ...recipe, steps: updated });
                    }}
                    placeholder={`Step ${i + 1}`}
                    multiline
                  />
                  <TouchableOpacity onPress={() => {
                    const updated = recipe.steps.filter((_, idx) => idx !== i);
                    setRecipe({ ...recipe, steps: updated });
                  }}>
                    <Text style={styles.removeIngredient}>×</Text>
                  </TouchableOpacity>
                </View>
              ))}
            </View>

            <View style={styles.actionRow}>
              <TouchableOpacity
                style={styles.secondaryButton}
                onPress={() => {
                  setStep('input');
                  setRecipe(null);
                }}
              >
                <Text style={styles.secondaryButtonText}>Try Another</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.saveButton} onPress={handleSave}>
                <Text style={styles.saveButtonText}>Save Recipe</Text>
              </TouchableOpacity>
            </View>

            <View style={{ height: 40 }} />
          </View>
        )}

        {/* Saving Step */}
        {step === 'saving' && (
          <View style={styles.loadingSection}>
            <ActivityIndicator size="large" color="#F2701E" />
            <Text style={styles.loadingTitle}>Saving Recipe...</Text>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FFF9F2' },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: HEADER_TOP,
    paddingBottom: 16,
    backgroundColor: '#FFF',
    borderBottomWidth: 1,
    borderBottomColor: '#F0F0F0',
  },
  backButton: { width: 60 },
  backText: { fontSize: 16, color: '#F2701E', fontWeight: '600' },
  headerTitle: { fontFamily: 'Anton_400Regular', fontSize: 20, color: '#0D2B63', letterSpacing: 0.3 },
  content: { flex: 1 },
  blockedState: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 40 },
  blockedIcon: { fontSize: 64, marginBottom: 16 },
  blockedTitle: { fontSize: 22, fontWeight: '700', color: '#1A1A1A' },
  blockedText: { fontSize: 15, color: '#888', textAlign: 'center', marginTop: 10 },

  // Input section
  inputSection: { padding: 20 },
  heroBox: {
    backgroundColor: '#FFF5F0',
    borderRadius: 16,
    padding: 24,
    alignItems: 'center',
    marginBottom: 24,
  },
  heroIcon: { fontSize: 48, marginBottom: 12 },
  heroTitle: { fontSize: 20, fontWeight: '700', color: '#1A1A1A', marginBottom: 8 },
  heroText: { fontSize: 15, color: '#666', textAlign: 'center', lineHeight: 22 },
  field: { marginBottom: 20 },
  label: { fontSize: 14, fontWeight: '600', color: '#333', marginBottom: 8 },
  input: {
    backgroundColor: '#FFF',
    borderRadius: 12,
    padding: 16,
    fontSize: 15,
    borderWidth: 1,
    borderColor: '#E0E0E0',
  },
  textArea: { minHeight: 200, paddingTop: 14, textAlignVertical: 'top' },
  errorBox: {
    backgroundColor: '#FFEBEE',
    borderRadius: 10,
    padding: 14,
    marginBottom: 20,
  },
  errorText: { color: '#C62828', fontSize: 14 },
  primaryButton: {
    backgroundColor: '#F2701E',
    borderRadius: 14,
    padding: 18,
    alignItems: 'center',
    marginBottom: 24,
  },
  primaryButtonText: { color: '#FFF', fontSize: 17, fontWeight: '700' },
  supportedBox: {
    backgroundColor: '#F5F5F5',
    borderRadius: 12,
    padding: 16,
  },
  supportedTitle: { fontSize: 13, fontWeight: '600', color: '#666', marginBottom: 8 },
  supportedText: { fontSize: 13, color: '#888', marginBottom: 4 },

  // Mode toggle + screenshot picker
  modeToggle: { flexDirection: 'row', backgroundColor: '#F0F0F0', borderRadius: 12, padding: 4, marginBottom: 20 },
  modeButton: { flex: 1, paddingVertical: 12, alignItems: 'center', borderRadius: 10 },
  modeButtonActive: { backgroundColor: '#FFF' },
  modeButtonText: { fontSize: 14, fontWeight: '600', color: '#888' },
  modeButtonTextActive: { color: '#1A1A1A' },
  screenshotRow: { marginBottom: 12 },
  screenshotPreview: { position: 'relative', marginRight: 10 },
  screenshotImage: { width: 100, height: 150, borderRadius: 10 },
  removeScreenshot: { position: 'absolute', top: -8, right: -8, width: 24, height: 24, borderRadius: 12, backgroundColor: '#FF5252', justifyContent: 'center', alignItems: 'center' },
  removeScreenshotText: { color: '#FFF', fontSize: 16, fontWeight: '700' },
  uploadButton: { backgroundColor: '#FFF', borderWidth: 2, borderColor: '#F2701E', borderStyle: 'dashed', borderRadius: 12, padding: 20, alignItems: 'center', marginBottom: 12 },
  uploadButtonText: { color: '#F2701E', fontSize: 16, fontWeight: '600' },
  screenshotHint: { fontSize: 13, color: '#888', lineHeight: 20, textAlign: 'center' },

  // Loading section
  loadingSection: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 40,
    paddingTop: 80,
  },
  loadingTitle: { fontSize: 18, fontWeight: '600', color: '#1A1A1A', marginTop: 20 },
  loadingText: { fontSize: 14, color: '#888', textAlign: 'center', marginTop: 8 },
  thumbnail: {
    width: 200,
    height: 200,
    borderRadius: 12,
    marginTop: 24,
  },

  // Review section
  reviewSection: { padding: 20 },
  successBadge: {
    backgroundColor: '#E8F5E9',
    borderRadius: 10,
    padding: 12,
    marginBottom: 16,
  },
  successText: { color: '#3C8D40', fontSize: 14, fontWeight: '600', textAlign: 'center' },
  previewImage: {
    width: '100%',
    height: 200,
    borderRadius: 12,
    marginBottom: 16,
  },
  titleImageWrap: { position: 'relative', marginBottom: 16 },
  titleImageEmpty: { backgroundColor: '#F1EADF', justifyContent: 'center', alignItems: 'center', marginBottom: 0 },
  changePhotoBtn: { position: 'absolute', bottom: 28, right: 12, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(13,43,99,0.85)', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20 },
  changePhotoText: { color: '#FFF', fontSize: 12.5, fontWeight: '600' },
  reviewCard: {
    backgroundColor: '#FFF',
    borderRadius: 16,
    padding: 20,
    marginBottom: 20,
  },
  reviewTitle: { fontSize: 22, fontWeight: '700', color: '#1A1A1A', marginBottom: 8 },
  reviewDescription: { fontSize: 15, color: '#666', lineHeight: 22, marginBottom: 16 },
  metaRow: { flexDirection: 'row', justifyContent: 'space-around' },
  metaItem: { alignItems: 'center' },
  metaValue: { fontSize: 18, fontWeight: '700', color: '#F2701E' },
  metaLabel: { fontSize: 12, color: '#888', marginTop: 2 },

  section: {
    backgroundColor: '#FFF',
    borderRadius: 16,
    padding: 20,
    marginBottom: 16,
  },
  equipHint: { fontSize: 12, color: '#8A8A8A', marginBottom: 8, lineHeight: 16 },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: '#1A1A1A', marginBottom: 12 },
  ingredientRow: {
    flexDirection: 'row',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#F5F5F5',
  },
  ingredientAmount: { width: 80, fontSize: 14, color: '#F2701E', fontWeight: '600' },
  ingredientName: { flex: 1, fontSize: 14, color: '#333' },
  stepRow: { flexDirection: 'row', marginBottom: 12 },
  stepNumber: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#F2701E',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  stepNumberText: { color: '#FFF', fontWeight: '700', fontSize: 13 },
  stepText: { flex: 1, fontSize: 14, color: '#333', lineHeight: 20 },
  tagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tag: {
    backgroundColor: '#FFF5F0',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
  },
  tagText: { fontSize: 13, color: '#F2701E', fontWeight: '500' },

  actionRow: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 8,
  },
  secondaryButton: {
    flex: 1,
    backgroundColor: '#F5F5F5',
    borderRadius: 14,
    padding: 16,
    alignItems: 'center',
  },
  secondaryButtonText: { fontSize: 15, fontWeight: '600', color: '#666' },
  saveButton: {
    flex: 2,
    backgroundColor: '#3C8D40',
    borderRadius: 14,
    padding: 16,
    alignItems: 'center',
  },
  saveButtonText: { fontSize: 15, fontWeight: '700', color: '#FFF' },
  // Video styles
  videoPreview: { marginBottom: 12 },
  videoPlaceholder: { backgroundColor: '#F5F5F5', borderRadius: 12, padding: 32, alignItems: 'center' },
  videoPlaceholderIcon: { fontSize: 48, marginBottom: 8 },
  videoPlaceholderText: { fontSize: 15, color: '#666', fontWeight: '500' },
  removeVideo: { marginTop: 12, alignItems: 'center' },
  removeVideoText: { fontSize: 14, color: '#E53935', fontWeight: '600' },
  // Edit styles for review step
  editLabel: { fontSize: 13, fontWeight: '600', color: '#666', marginBottom: 6, marginTop: 12 },
  editHint: { fontSize: 11, fontWeight: '500', color: '#AAA' },
  tagPickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tagPick: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, backgroundColor: '#F6F1EA', borderWidth: 1, borderColor: '#EEE' },
  tagPickActive: { backgroundColor: '#F2701E', borderColor: '#F2701E' },
  tagPickText: { fontSize: 13, color: '#666', fontWeight: '600' },
  tagPickTextActive: { color: '#FFF' },
  editInput: { backgroundColor: '#F5F5F5', borderRadius: 10, padding: 14, fontSize: 16, color: '#1A1A1A' },
  editTextArea: { minHeight: 80, textAlignVertical: 'top' },
  metaEditRow: { flexDirection: 'row', marginTop: 18, gap: 8 },
  metaEditItem: { flex: 1 },
  metaEditLabel: { fontSize: 12, color: '#8A8A8A', marginTop: 5, textAlign: 'center' },
  editInputSmall: { backgroundColor: '#F5F5F5', borderRadius: 10, padding: 12, fontSize: 15, textAlign: 'center', color: '#1A1A1A' },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  addLink: { fontSize: 14, color: '#F2701E', fontWeight: '600' },
  ingredientEditRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 8, gap: 6 },
  ingredientAmountInput: { width: 50, backgroundColor: '#F5F5F5', borderRadius: 8, padding: 10, fontSize: 14, textAlign: 'center' },
  ingredientUnitInput: { width: 60, backgroundColor: '#F5F5F5', borderRadius: 8, padding: 10, fontSize: 14 },
  ingredientNameInput: { flex: 1, backgroundColor: '#F5F5F5', borderRadius: 8, padding: 10, fontSize: 14 },
  removeIngredient: { fontSize: 22, color: '#E53935', fontWeight: '600', paddingHorizontal: 8 },
  stepEditRow: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 10 },
  stepEditInput: { flex: 1, backgroundColor: '#F5F5F5', borderRadius: 8, padding: 10, fontSize: 14, minHeight: 40 },
});
