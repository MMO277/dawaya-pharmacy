/**
 * Runs automatically after `npx cap sync android` (Capacitor CLI hook
 * `capacitor:sync:after`, chained after patch-android-push.mjs), including
 * in the APK workflow where the android/ project is generated fresh on
 * every build. The workflow also runs it explicitly after cap sync.
 *
 * Wires the biometric app lock into the generated Android project:
 * - writes DawayaBiometricLock.java (AndroidX BiometricPrompt overlay over
 *   the saved session, device PIN/pattern fallback, Google fallback) and a
 *   MainActivity that registers its JS bridge (DawayaBiometricBridge) and
 *   forwards the lifecycle (cold-start lock, re-lock after 30s background),
 * - declares USE_BIOMETRIC / USE_FINGERPRINT and the optional fingerprint
 *   hardware feature, so phones without a sensor can still install,
 * - adds the androidx.biometric dependency to the app module.
 * Idempotent; fails the sync loudly if an anchor drifts instead of
 * silently shipping an APK whose lock toggle can never appear.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const manifestPath = 'android/app/src/main/AndroidManifest.xml';
if (!existsSync(manifestPath)) {
  console.log('patch-android-biometric: no android project, skipping');
  process.exit(0);
}

const javaDir = 'android/app/src/main/java/online/dawaya/pharmacy';
const mainActivityPath = `${javaDir}/MainActivity.java`;
if (!existsSync(mainActivityPath)) {
  throw new Error(`patch-android-biometric: ${mainActivityPath} not found; appId/package drifted`);
}

const BIOMETRIC_LOCK_JAVA = `package online.dawaya.pharmacy;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import java.util.concurrent.Executor;
import java.util.function.Supplier;
import org.json.JSONObject;

/**
 * Biometric app lock: a native full-screen overlay over the saved Firebase
 * session, unlocked with AndroidX BiometricPrompt (fingerprint/face, device
 * PIN/pattern fallback on Android 11+). It never creates a session and never
 * stores tokens; the only persisted state is "enabled" plus the uid the lock
 * was enabled for, so sign-out can clear the binding. The Google fallback
 * clears the lock and asks the web layer to sign out and show the normal
 * Google sign-in, so nobody can be locked out permanently — including when
 * the enrolled fingerprint is later removed from the phone.
 */
public final class DawayaBiometricLock {
    private static final String PREFS = "dawaya_biometric_lock";
    private static final String KEY_ENABLED = "enabled";
    private static final String KEY_UID = "uid";
    private static final long RELOCK_AFTER_MS = 30000L;
    private static final int NAVY = 0xFF101E36;
    private static final int ACCENT = 0xFF0A6B4E;

    // Process-wide: a cold start is always locked, a rotation or a brief
    // trip to another app (<30s in background) is not.
    private static boolean processUnlocked = false;
    private static long backgroundedAt = 0L;

    private final FragmentActivity activity;
    private final Supplier<WebView> webViewSupplier;
    private final String appNameAr;
    private final Handler handler = new Handler(Looper.getMainLooper());

    private FrameLayout overlay;
    private TextView statusText;
    private Button primaryButton;
    private Button googleButton;
    private boolean promptInFlight = false;
    private boolean fallbackPending = false;
    private int fallbackAttempts = 0;

    public DawayaBiometricLock(FragmentActivity activity, Supplier<WebView> webViewSupplier, String appNameAr) {
        this.activity = activity;
        this.webViewSupplier = webViewSupplier;
        this.appNameAr = appNameAr;
    }

    private SharedPreferences prefs() {
        return activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public boolean isEnabled() {
        try {
            return prefs().getBoolean(KEY_ENABLED, false);
        } catch (Throwable t) {
            return false;
        }
    }

    private String boundUid() {
        try {
            String uid = prefs().getString(KEY_UID, "");
            return uid == null ? "" : uid;
        } catch (Throwable t) {
            return "";
        }
    }

    private int strongBiometricCode() {
        try {
            return BiometricManager.from(activity)
                .canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);
        } catch (Throwable t) {
            return BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE;
        }
    }

    private boolean deviceCredentialAvailable() {
        if (Build.VERSION.SDK_INT < 30) return false;
        try {
            return BiometricManager.from(activity)
                .canAuthenticate(BiometricManager.Authenticators.DEVICE_CREDENTIAL)
                == BiometricManager.BIOMETRIC_SUCCESS;
        } catch (Throwable t) {
            return false;
        }
    }

    // ---- lifecycle (called from MainActivity) ----

    /** Cold start: cover the WebView before any saved-session content shows. */
    public void onCreateLock() {
        if (isEnabled() && !processUnlocked) showOverlay(false);
    }

    public void onResumeLock() {
        if (!isEnabled()) return;
        if (fallbackPending) {
            showOverlay(false);
            return;
        }
        long now = System.currentTimeMillis();
        if (!processUnlocked || (backgroundedAt > 0 && now - backgroundedAt > RELOCK_AFTER_MS)) {
            processUnlocked = false;
            showOverlay(true);
        }
        backgroundedAt = 0L;
    }

    public void onPauseLock() {
        if (processUnlocked && !promptInFlight && !isOverlayVisible()) {
            backgroundedAt = System.currentTimeMillis();
        }
    }

    /** Returns true when the lock screen consumed the back press. */
    public boolean onBackPressedLock() {
        if (isOverlayVisible()) {
            activity.moveTaskToBack(true);
            return true;
        }
        return false;
    }

    // ---- overlay ----

    private boolean isOverlayVisible() {
        return overlay != null && overlay.getParent() != null;
    }

    private int dp(int value) {
        return Math.round(value * activity.getResources().getDisplayMetrics().density);
    }

    private GradientDrawable rounded(int fillColor, int strokeColor) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setShape(GradientDrawable.RECTANGLE);
        drawable.setCornerRadius(dp(14));
        drawable.setColor(fillColor);
        if (strokeColor != 0) drawable.setStroke(dp(1), strokeColor);
        return drawable;
    }

    private void buildOverlay() {
        overlay = new FrameLayout(activity);
        overlay.setBackgroundColor(NAVY);
        overlay.setClickable(true);
        overlay.setFocusable(true);
        overlay.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);

        LinearLayout column = new LinearLayout(activity);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER);
        column.setPadding(dp(32), dp(32), dp(32), dp(32));
        column.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);

        TextView title = new TextView(activity);
        title.setText(appNameAr + " مقفول");
        title.setTextColor(Color.WHITE);
        title.setTextSize(26f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setGravity(Gravity.CENTER);
        column.addView(title, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView subtitle = new TextView(activity);
        subtitle.setText("افتح ببصمتك أو قفل الموبايل عشان تكمل. جلستك محفوظة ومش هتحتاج تسجل دخول من أول وجديد.");
        subtitle.setTextColor(0xFFCBD5E1);
        subtitle.setTextSize(15f);
        subtitle.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams subtitleParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        subtitleParams.topMargin = dp(12);
        column.addView(subtitle, subtitleParams);

        statusText = new TextView(activity);
        statusText.setTextColor(0xFFFCA5A5);
        statusText.setTextSize(14f);
        statusText.setGravity(Gravity.CENTER);
        statusText.setVisibility(View.GONE);
        LinearLayout.LayoutParams statusParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        statusParams.topMargin = dp(16);
        column.addView(statusText, statusParams);

        primaryButton = new Button(activity);
        primaryButton.setText("فتح بالبصمة");
        primaryButton.setTextColor(Color.WHITE);
        primaryButton.setTextSize(16f);
        primaryButton.setTypeface(Typeface.DEFAULT_BOLD);
        primaryButton.setAllCaps(false);
        primaryButton.setBackground(rounded(ACCENT, 0));
        primaryButton.setMinHeight(dp(56));
        primaryButton.setContentDescription("فتح التطبيق بالبصمة");
        primaryButton.setOnClickListener(v -> promptForLock());
        LinearLayout.LayoutParams primaryParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        primaryParams.topMargin = dp(28);
        column.addView(primaryButton, primaryParams);

        googleButton = new Button(activity);
        googleButton.setText("الدخول بحساب جوجل");
        googleButton.setTextColor(Color.WHITE);
        googleButton.setTextSize(15f);
        googleButton.setAllCaps(false);
        googleButton.setBackground(rounded(Color.TRANSPARENT, 0xFF94A3B8));
        googleButton.setMinHeight(dp(52));
        googleButton.setContentDescription("تسجيل الخروج والدخول بحساب جوجل");
        googleButton.setOnClickListener(v -> startGoogleFallback());
        LinearLayout.LayoutParams googleParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        googleParams.topMargin = dp(12);
        column.addView(googleButton, googleParams);

        overlay.addView(column, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void setStatus(String message) {
        if (statusText == null) return;
        if (message == null || message.isEmpty()) {
            statusText.setVisibility(View.GONE);
            statusText.setText("");
        } else {
            statusText.setText(message);
            statusText.setVisibility(View.VISIBLE);
        }
    }

    private void refreshOverlayButtons() {
        if (overlay == null) return;
        boolean strongOk = strongBiometricCode() == BiometricManager.BIOMETRIC_SUCCESS;
        boolean deviceOk = deviceCredentialAvailable();
        if (strongOk) {
            primaryButton.setVisibility(View.VISIBLE);
            primaryButton.setText("فتح بالبصمة");
            primaryButton.setEnabled(!fallbackPending);
        } else if (deviceOk) {
            // Fingerprint removed after enabling: the phone lock still works.
            primaryButton.setVisibility(View.VISIBLE);
            primaryButton.setText("فتح بقفل الموبايل");
            primaryButton.setEnabled(!fallbackPending);
            setStatus("البصمة مش متاحة على الموبايل دلوقتي. افتح بقفل الموبايل أو ادخل بحساب جوجل.");
        } else {
            primaryButton.setVisibility(View.GONE);
            setStatus("البصمة مش متاحة على الموبايل دلوقتي. ادخل بحساب جوجل عشان تكمل.");
        }
        googleButton.setEnabled(true);
    }

    private void showOverlay(boolean autoPrompt) {
        activity.runOnUiThread(() -> {
            try {
                if (!isEnabled()) return;
                if (overlay == null) buildOverlay();
                if (!isOverlayVisible()) {
                    ViewGroup decor = (ViewGroup) activity.getWindow().getDecorView();
                    decor.addView(overlay, new ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                }
                overlay.bringToFront();
                refreshOverlayButtons();
                if (autoPrompt && !fallbackPending
                        && (strongBiometricCode() == BiometricManager.BIOMETRIC_SUCCESS
                            || deviceCredentialAvailable())) {
                    promptForLock();
                }
            } catch (Throwable ignored) {}
        });
    }

    private void hideOverlay() {
        activity.runOnUiThread(() -> {
            try {
                if (overlay != null && overlay.getParent() instanceof ViewGroup) {
                    ((ViewGroup) overlay.getParent()).removeView(overlay);
                }
            } catch (Throwable ignored) {}
        });
    }

    // ---- BiometricPrompt ----

    private static String errorCodeName(int errorCode) {
        switch (errorCode) {
            case BiometricPrompt.ERROR_USER_CANCELED:
            case BiometricPrompt.ERROR_CANCELED:
                return "user-cancelled";
            case BiometricPrompt.ERROR_NEGATIVE_BUTTON:
                return "negative-button";
            case BiometricPrompt.ERROR_LOCKOUT:
                return "lockout";
            case BiometricPrompt.ERROR_LOCKOUT_PERMANENT:
                return "lockout-permanent";
            case BiometricPrompt.ERROR_NO_BIOMETRICS:
                return "no-biometric";
            case BiometricPrompt.ERROR_HW_NOT_PRESENT:
                return "no-hardware";
            case BiometricPrompt.ERROR_HW_UNAVAILABLE:
                return "hw-unavailable";
            case BiometricPrompt.ERROR_TIMEOUT:
                return "timeout";
            case BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL:
                return "no-device-credential";
            case BiometricPrompt.ERROR_NO_SPACE:
                return "no-space";
            case BiometricPrompt.ERROR_UNABLE_TO_PROCESS:
                return "unable-to-process";
            default:
                return "error-" + errorCode;
        }
    }

    private static String arabicError(String code) {
        switch (code) {
            case "user-cancelled":
                return "اتلغت محاولة البصمة. تقدر تجرب تاني أو تدخل بحساب جوجل.";
            case "lockout":
                return "محاولات بصمة غلط كتير، فالبصمة وقفت شوية. استنى لحظات وجرب تاني، أو افتح بقفل الموبايل أو حساب جوجل.";
            case "lockout-permanent":
                return "البصمة اتقفلت بعد محاولات غلط كتير. افتح بقفل الموبايل أو ادخل بحساب جوجل.";
            case "no-biometric":
                return "مفيش بصمة متسجلة على الموبايل ده دلوقتي. افتح بقفل الموبايل أو ادخل بحساب جوجل.";
            case "no-hardware":
            case "hw-unavailable":
                return "حساس البصمة مش متاح دلوقتي. ادخل بحساب جوجل عشان تكمل.";
            case "timeout":
                return "محاولة البصمة خدت وقت طويل. جرب تاني.";
            default:
                return "تعذر تأكيد البصمة. جرب تاني أو ادخل بحساب جوجل.";
        }
    }

    private BiometricPrompt.PromptInfo buildPromptInfo(String title, String subtitle) {
        BiometricPrompt.PromptInfo.Builder builder = new BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setSubtitle(subtitle)
            .setConfirmationRequired(false);
        boolean strongOk = strongBiometricCode() == BiometricManager.BIOMETRIC_SUCCESS;
        if (Build.VERSION.SDK_INT >= 30) {
            int authenticators = strongOk
                ? BiometricManager.Authenticators.BIOMETRIC_STRONG
                    | BiometricManager.Authenticators.DEVICE_CREDENTIAL
                : BiometricManager.Authenticators.DEVICE_CREDENTIAL;
            builder.setAllowedAuthenticators(authenticators);
        } else {
            builder.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG);
            builder.setNegativeButtonText("الدخول بجوجل");
        }
        return builder.build();
    }

    private void promptForLock() {
        runPrompt("فتح " + appNameAr, "استخدم بصمتك أو قفل الموبايل", true);
    }

    private void runPrompt(String title, String subtitle, boolean forLock) {
        activity.runOnUiThread(() -> {
            if (promptInFlight) {
                if (!forLock) notifyJsResult(false, "busy", "A biometric prompt is already open.");
                return;
            }
            try {
                Executor executor = ContextCompat.getMainExecutor(activity);
                BiometricPrompt prompt = new BiometricPrompt(activity, executor,
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(
                                @NonNull BiometricPrompt.AuthenticationResult result) {
                            promptInFlight = false;
                            if (forLock) {
                                processUnlocked = true;
                                backgroundedAt = 0L;
                                setStatus("");
                                hideOverlay();
                            } else {
                                notifyJsResult(true, "ok", "");
                            }
                        }

                        @Override
                        public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                            promptInFlight = false;
                            String code = errorCodeName(errorCode);
                            if (forLock) {
                                if ("negative-button".equals(code)) {
                                    startGoogleFallback();
                                } else {
                                    refreshOverlayButtons();
                                    setStatus(arabicError(code));
                                }
                            } else {
                                notifyJsResult(false, code, errString == null ? "" : errString.toString());
                            }
                        }

                        @Override
                        public void onAuthenticationFailed() {
                            if (forLock) setStatus("البصمة مش متعرف عليها، جرّب تاني.");
                        }
                    });
                promptInFlight = true;
                prompt.authenticate(buildPromptInfo(title, subtitle));
            } catch (Throwable t) {
                promptInFlight = false;
                if (forLock) {
                    refreshOverlayButtons();
                    setStatus(arabicError("hw-unavailable"));
                } else {
                    notifyJsResult(false, "start-failed", String.valueOf(t.getMessage()));
                }
            }
        });
    }

    // ---- Google fallback ----

    private void startGoogleFallback() {
        // The lock is cleared first: after sign-out the next account on this
        // phone must not inherit it. The overlay stays up until the web layer
        // acknowledges (sign-out done, Google sign-in shown), so the saved
        // session is never visible in between.
        try {
            prefs().edit().putBoolean(KEY_ENABLED, false).remove(KEY_UID).apply();
        } catch (Throwable ignored) {}
        processUnlocked = true;
        backgroundedAt = 0L;
        fallbackPending = true;
        fallbackAttempts = 0;
        if (overlay == null) buildOverlay();
        showOverlay(false);
        setStatus("بنجهز تسجيل الدخول بحساب جوجل...");
        if (primaryButton != null) primaryButton.setVisibility(View.GONE);
        tryCallFallbackJs();
    }

    private void tryCallFallbackJs() {
        if (!fallbackPending) return;
        WebView webView = null;
        try {
            webView = webViewSupplier.get();
        } catch (Throwable ignored) {}
        if (webView == null) {
            scheduleFallbackRetry();
            return;
        }
        final WebView target = webView;
        activity.runOnUiThread(() -> {
            try {
                target.evaluateJavascript(
                    "(function(){if(window.__dawayaBiometricFallbackGoogle){"
                        + "window.__dawayaBiometricFallbackGoogle();return 'called';}return 'missing';})()",
                    value -> {
                        if (value != null && value.contains("called")) {
                            // Web handler is running; it acknowledges when the
                            // sign-out finished. If it never does, offer a retry
                            // instead of dropping the overlay over a live session.
                            handler.postDelayed(() -> {
                                if (fallbackPending) {
                                    setStatus("لسه بنجهز تسجيل الدخول. اضغط «الدخول بحساب جوجل» تاني لو الشاشة ما اتغيرتش.");
                                    if (googleButton != null) googleButton.setEnabled(true);
                                }
                            }, 20000L);
                        } else {
                            scheduleFallbackRetry();
                        }
                    });
            } catch (Throwable t) {
                scheduleFallbackRetry();
            }
        });
    }

    private void scheduleFallbackRetry() {
        if (!fallbackPending) return;
        fallbackAttempts++;
        if (fallbackAttempts > 30) {
            setStatus("التطبيق لسه بيجهز. اضغط «الدخول بحساب جوجل» تاني.");
            if (googleButton != null) googleButton.setEnabled(true);
            fallbackPending = false;
            return;
        }
        handler.postDelayed(this::tryCallFallbackJs, 1000L);
    }

    // ---- JS bridge (window.DawayaBiometricBridge) ----

    private void notifyJsResult(boolean ok, String code, String message) {
        try {
            JSONObject result = new JSONObject();
            result.put("ok", ok);
            result.put("code", code);
            result.put("message", message == null ? "" : message);
            final String js = "if(window.__onAndroidBiometricResult){window.__onAndroidBiometricResult("
                + JSONObject.quote(result.toString()) + ");}";
            activity.runOnUiThread(() -> {
                try {
                    WebView webView = webViewSupplier.get();
                    if (webView != null) webView.evaluateJavascript(js, null);
                } catch (Throwable ignored) {}
            });
        } catch (Throwable ignored) {}
    }

    public final class Bridge {
        @JavascriptInterface
        public String biometricStatus() {
            try {
                int code = strongBiometricCode();
                JSONObject status = new JSONObject();
                status.put("available", code == BiometricManager.BIOMETRIC_SUCCESS);
                status.put("enrolled", code == BiometricManager.BIOMETRIC_SUCCESS);
                status.put("code", code);
                status.put("enabled", isEnabled());
                status.put("uid", boundUid());
                return status.toString();
            } catch (Throwable t) {
                return "{\\"available\\":false,\\"enrolled\\":false,\\"code\\":-1,\\"enabled\\":false,\\"uid\\":\\"\\"}";
            }
        }

        @JavascriptInterface
        public boolean isBiometricLockEnabled() {
            return isEnabled();
        }

        @JavascriptInterface
        public boolean setBiometricLockEnabled(boolean enabled, String uid) {
            try {
                SharedPreferences.Editor editor = prefs().edit().putBoolean(KEY_ENABLED, enabled);
                if (enabled && uid != null && !uid.isEmpty()) {
                    editor.putString(KEY_UID, uid);
                } else {
                    editor.remove(KEY_UID);
                }
                boolean saved = editor.commit();
                // The user just confirmed with the prompt (enable) or turned
                // the lock off: never re-lock immediately on the next resume.
                processUnlocked = true;
                backgroundedAt = 0L;
                if (!enabled) hideOverlay();
                return saved;
            } catch (Throwable t) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean authenticateBiometric(String title, String subtitle) {
            runPrompt(
                title == null || title.isEmpty() ? "تأكيد الهوية" : title,
                subtitle == null || subtitle.isEmpty() ? "استخدم بصمتك أو قفل الموبايل" : subtitle,
                false);
            return true;
        }

        @JavascriptInterface
        public void biometricFallbackAcknowledged() {
            fallbackPending = false;
            hideOverlay();
        }

        @JavascriptInterface
        public void clearBiometricLock() {
            setBiometricLockEnabled(false, "");
        }
    }

    public Bridge bridge() {
        return new Bridge();
    }
}`;

const MAIN_ACTIVITY_JAVA = `package online.dawaya.pharmacy;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

/**
 * Generated by scripts/patch-android-biometric.mjs on every cap sync.
 * Adds the biometric app lock (DawayaBiometricLock) over the saved session:
 * overlay on cold start, re-lock after 30s in background, Google fallback.
 */
public class MainActivity extends BridgeActivity {
    private DawayaBiometricLock biometricLock;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        biometricLock = new DawayaBiometricLock(
            this,
            () -> (getBridge() != null ? getBridge().getWebView() : null),
            "دوايا صيدليات");
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().addJavascriptInterface(
                    biometricLock.bridge(), "DawayaBiometricBridge");
            }
        } catch (Throwable ignored) {}
        biometricLock.onCreateLock();
    }

    @Override
    public void onResume() {
        super.onResume();
        if (biometricLock != null) biometricLock.onResumeLock();
    }

    @Override
    public void onPause() {
        if (biometricLock != null) biometricLock.onPauseLock();
        super.onPause();
    }

    @Override
    public void onBackPressed() {
        if (biometricLock != null && biometricLock.onBackPressedLock()) return;
        super.onBackPressed();
    }
}`;

writeFileSync(`${javaDir}/DawayaBiometricLock.java`, BIOMETRIC_LOCK_JAVA);
writeFileSync(mainActivityPath, MAIN_ACTIVITY_JAVA);

let manifest = readFileSync(manifestPath, 'utf8');
const internetAnchor = '<uses-permission android:name="android.permission.INTERNET" />';
if (!manifest.includes(internetAnchor))
  throw new Error('patch-android-biometric: INTERNET permission anchor not found in AndroidManifest.xml');
if (!manifest.includes('android.permission.USE_BIOMETRIC')) {
  manifest = manifest.replace(internetAnchor,
    `${internetAnchor}\n    <uses-permission android:name="android.permission.USE_BIOMETRIC" />\n    <uses-permission android:name="android.permission.USE_FINGERPRINT" />\n    <uses-feature android:name="android.hardware.fingerprint" android:required="false" />`);
}
writeFileSync(manifestPath, manifest);

const gradlePath = 'android/app/build.gradle';
let gradle = readFileSync(gradlePath, 'utf8');
if (!gradle.includes('androidx.biometric:biometric')) {
  if (!gradle.includes('dependencies {'))
    throw new Error('patch-android-biometric: dependencies block not found in android/app/build.gradle');
  gradle = gradle.replace('dependencies {',
    "dependencies {\n    implementation 'androidx.biometric:biometric:1.1.0'", 1);
  writeFileSync(gradlePath, gradle);
}

const checkManifest = readFileSync(manifestPath, 'utf8');
const checkLock = readFileSync(`${javaDir}/DawayaBiometricLock.java`, 'utf8');
const checkMain = readFileSync(mainActivityPath, 'utf8');
const checkGradle = readFileSync(gradlePath, 'utf8');
if (!checkManifest.includes('android.permission.USE_BIOMETRIC')
  || !checkLock.includes('BiometricPrompt')
  || !checkMain.includes('DawayaBiometricBridge')
  || !checkGradle.includes('androidx.biometric:biometric:1.1.0'))
  throw new Error('patch-android-biometric: patch did not stick');
console.log('patch-android-biometric: BiometricPrompt app lock wired');
