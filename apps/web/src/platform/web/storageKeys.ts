/**
 * Plan 1.2 Task 15: every browser-storage identifier the web app uses, in one place.
 *
 * The app was renamed from Earmark to Bard, but these keep the old name on
 * purpose. They name data already on people's devices. Renaming them would
 * sign every user out (the auth database), forget local progress, settings
 * and the download list (the main database), and break a sign-in that is
 * mid-redirect (the session keys). Nobody sees these names. Do not rename
 * them, and add new ones here.
 */

/** IndexedDB: the key-value store (settings, queue, caches, download records). */
export const KV_DB_NAME = 'earmark';

/** IndexedDB: OAuth credentials and tokens, shared by the page and the service worker. */
export const AUTH_DB_NAME = 'earmark-auth';

/** BroadcastChannel the page and the SW use to re-read the auth record after a change. */
export const AUTH_CHANNEL = 'earmark-auth';

/** sessionStorage: the PKCE verifier between the sign-in redirect and its return. */
export const PKCE_VERIFIER_KEY = 'earmark-pkce-verifier';

/** sessionStorage: the OAuth `state` checked on return. */
export const OAUTH_STATE_KEY = 'earmark-oauth-state';

/** sessionStorage: "already reloaded once for the service worker" (never loops). */
export const SW_RELOAD_KEY = 'earmark-sw-reload';

/**
 * Demo mode only (plan 1.2 final review): its own auth database and channel, so
 * a demo on the dev origin never clears or replaces the real sign-in.
 */
export const DEMO_AUTH_DB_NAME = 'bard-demo-auth';
export const DEMO_AUTH_CHANNEL = 'bard-demo-auth';

/** sessionStorage: Setup step 1's unsaved Client ID and secret (plan 1.2 Task 13). */
export const SETUP_DRAFT_KEY = 'setup-key-draft';

/** Plan 1.3 Task 0: player preferences stored in localStorage. */
export const PLAYER_CONTROLS_KEY = 'bard-player-controls';
export const ANIMATED_PLAYER_KEY = 'bard-animated-player';
export const TAP_HINT_KEY = 'bard-tap-hint-count-2';
/** Plan 1.4 Task 5: which player background this device shows. */
export const PLAYER_BACKGROUND_KEY = 'bard-player-background';
/** Plan 2.4: how much text of a narrated ebook the small player at the tray shows. */
export const TRAY_TEXT_KEY = 'bard-tray-text';
export const TRAY_COVER_KEY = 'bard-tray-cover';
/** Whether the player shows what is being said, and where: beside the cover or under it. */
export const TEXT_BESIDE_KEY = 'bard-text-beside-cover';
/** How much larger the player is while its controls are hidden: 0 to 100. */
export const REST_SIZE_KEY = 'bard-player-rest-size';
/** Plan 1.5 Task 4: whether the player keeps this device's screen on. */
export const KEEP_SCREEN_ON_KEY = 'bard-keep-screen-on';
/** Plan 3.1 Task 11: what the sound on this phone does when headphones go, and after a call. */
export const PAUSE_ON_UNPLUG_KEY = 'bard-pause-on-unplug';
export const RESUME_AFTER_CALL_KEY = 'bard-resume-after-call';
/** Plan 3.2 Task 5: whether this phone downloads over Wi-Fi alone. */
export const DOWNLOAD_ON_WIFI_ONLY_KEY = 'bard-download-on-wifi-only';
/** Whether the books that are under way are downloaded to this device without being asked for. */
export const KEEP_CURRENT_KEY = 'bard-keep-current-downloaded';
/** Plan 3.2 Task 6: whether a shake adds to the sleep timer. */
export const SHAKE_TO_EXTEND_KEY = 'bard-shake-to-extend';
/** Whether what is being said is on the lock screen of this phone. */
export const LOCK_LINES_KEY = 'bard-lock-lines';
/** Whether a sleep timer of minutes waits for the end of the scene. */
export const SLEEP_AT_SCENE_KEY = 'bard-sleep-at-scene';
/** The last lengths of the sleep timer on this device, when it starts by itself, and until when it doesn't. */
export const SLEEP_LENGTHS_KEY = 'bard-sleep-lengths';
export const BEDTIME_KEY = 'bard-bedtime';
export const BEDTIME_OFF_KEY = 'bard-bedtime-off-until';
/** Plan 4b: whether this device has an e-ink screen, whether Bard is white on black there, whether volume keys turn pages, and how often the screen is cleared. */
export const E_INK_KEY = 'bard-e-ink';
export const INK_NIGHT_KEY = 'bard-ink-night';
export const VOLUME_TURNS_KEY = 'bard-volume-turns';
export const CLEAR_EVERY_KEY = 'bard-clear-every';
/** The paired phone whose voice this device's page goes along with. */
export const VOICE_PHONE_KEY = 'bard-voice-phone';
/** The order of the Library page on this device. */
export const LIBRARY_SORT_KEY = 'bard-library-sort';
/** Whether a finger on either side of a book's page changes how bright it is. */
export const SLIDE_BRIGHTNESS_KEY = 'bard-slide-brightness';
/** sessionStorage: the listener allows Bard to add books, and is on the way through Google's page. */
export const ADDING_KEY = 'bard-adding';

/** localStorage: when Bard for Android may ask again for the listener's own Google key. */
export const ASK_KEY_AFTER_KEY = 'bard-ask-key-after';

/** How late the sound of this device comes out, for playing in step with another (`app/together.ts`). */
export const SOUND_DELAY_KEY = 'bard-sound-delay';
