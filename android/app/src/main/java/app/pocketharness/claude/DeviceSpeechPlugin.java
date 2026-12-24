package app.pocketharness.claude;

import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Locale;

@CapacitorPlugin(name = "DeviceSpeech")
public class DeviceSpeechPlugin extends Plugin implements TextToSpeech.OnInitListener {
    private TextToSpeech tts;
    private boolean ready = false;
    private boolean failed = false;
    private PluginCall pendingCall;
    private PluginCall activeCall;
    private String activeUtteranceId;

    @Override
    public void load() {
        initialize();
    }

    private void initialize() {
        if (tts != null && !failed) return;
        if (tts != null) {
            tts.shutdown();
            tts = null;
        }
        ready = false;
        failed = false;
        tts = new TextToSpeech(getContext(), this);
    }

    @Override
    public void onInit(int status) {
        if (status != TextToSpeech.SUCCESS) {
            ready = false;
            failed = true;
            PluginCall call = pendingCall;
            pendingCall = null;
            if (call != null) call.reject("Speech synthesis is unavailable on this device.");
            return;
        }
        ready = true;
        failed = false;
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override
            public void onStart(String utteranceId) {
                // Speaking started; the JavaScript call resolves when playback finishes.
            }

            @Override
            public void onDone(String utteranceId) {
                finishActive(utteranceId, false, null);
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onError(String utteranceId) {
                finishActive(utteranceId, true, "Speech synthesis failed.");
            }

            @Override
            public void onError(String utteranceId, int errorCode) {
                finishActive(utteranceId, true, "Speech synthesis failed.");
            }

            @Override
            public void onStop(String utteranceId, boolean interrupted) {
                finishActive(utteranceId, false, null);
            }
        });
        PluginCall call = pendingCall;
        pendingCall = null;
        if (call != null) speakNow(call);
    }

    @PluginMethod
    public void speak(PluginCall call) {
        if (failed) initialize();
        if (tts == null) initialize();
        if (!ready) {
            if (pendingCall != null) pendingCall.reject("Speech request was replaced.");
            pendingCall = call;
            return;
        }
        speakNow(call);
    }

    private void speakNow(PluginCall call) {
        String text = call.getString("text", "");
        if (text == null || text.trim().isEmpty()) {
            call.reject("Text is required for speech synthesis.");
            return;
        }
        if (pendingCall != null) {
            pendingCall.reject("Speech request was replaced.");
            pendingCall = null;
        }
        if (activeCall != null) finishActive(activeUtteranceId, false, null);
        tts.stop();

        String language = call.getString("language", "en-US");
        Locale locale = Locale.forLanguageTag(language == null || language.isBlank() ? "en-US" : language);
        int languageResult = tts.setLanguage(locale);
        if (languageResult == TextToSpeech.LANG_MISSING_DATA || languageResult == TextToSpeech.LANG_NOT_SUPPORTED) {
            int fallback = tts.setLanguage(Locale.getDefault());
            if (fallback == TextToSpeech.LANG_MISSING_DATA || fallback == TextToSpeech.LANG_NOT_SUPPORTED) {
                call.reject("The selected speech language is not installed on this device.");
                return;
            }
        }

        double pitchValue = call.getDouble("pitch", 1.0);
        double rateValue = call.getDouble("rate", 1.0);
        float pitch = (float) Math.max(0.5, Math.min(2.0, pitchValue));
        float rate = (float) Math.max(0.5, Math.min(2.0, rateValue));
        tts.setPitch(pitch);
        tts.setSpeechRate(rate);

        String utteranceId = "pocketcode-" + System.currentTimeMillis();
        activeCall = call;
        activeUtteranceId = utteranceId;
        int result = tts.speak(text, TextToSpeech.QUEUE_FLUSH, new Bundle(), utteranceId);
        if (result == TextToSpeech.ERROR) {
            finishActive(utteranceId, true, "Could not start speech synthesis.");
        }
    }

    private void finishActive(String utteranceId, boolean failed, String message) {
        if (activeUtteranceId == null || !activeUtteranceId.equals(utteranceId)) return;
        PluginCall call = activeCall;
        activeCall = null;
        activeUtteranceId = null;
        if (call == null) return;
        if (failed) {
            call.reject(message == null ? "Speech synthesis failed." : message);
        } else {
            JSObject result = new JSObject();
            result.put("speaking", false);
            call.resolve(result);
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        if (pendingCall != null) {
            JSObject pendingResult = new JSObject();
            pendingResult.put("speaking", false);
            pendingResult.put("stopped", true);
            pendingCall.resolve(pendingResult);
            pendingCall = null;
        }
        if (activeCall != null) finishActive(activeUtteranceId, false, null);
        if (tts != null) tts.stop();
        JSObject result = new JSObject();
        result.put("speaking", false);
        call.resolve(result);
    }

    @Override
    protected void handleOnDestroy() {
        if (pendingCall != null) {
            pendingCall.reject("Speech synthesis stopped.");
            pendingCall = null;
        }
        if (activeCall != null) {
            JSObject result = new JSObject();
            result.put("speaking", false);
            activeCall.resolve(result);
            activeCall = null;
        }
        activeUtteranceId = null;
        if (tts != null) {
            tts.stop();
            tts.shutdown();
            tts = null;
        }
        ready = false;
    }
}
