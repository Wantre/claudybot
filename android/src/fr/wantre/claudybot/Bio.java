package fr.wantre.claudybot;

import android.app.Activity;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import org.json.JSONObject;

import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;

/** Empreinte (Android 9 et plus) : une clé P-256 dans le coffre matériel, utilisable seulement après l'empreinte. */
class Bio {
    static final String ALIAS = "cbr-unlock";

    interface Reply { void send(JSONObject o); }

    static String state(Activity a) {
        if (Build.VERSION.SDK_INT < 28) return "unsupported";
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                BiometricManager m = a.getSystemService(BiometricManager.class);
                int r = Build.VERSION.SDK_INT >= 30 ? m.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) : m.canAuthenticate();
                return r == BiometricManager.BIOMETRIC_SUCCESS ? "ready" : "none";
            }
            return "ready";
        } catch (Exception e) { return "unsupported"; }
    }

    /** Nouvelle clé : renvoie sa partie publique (X.509, base64). */
    static String create() throws Exception {
        KeyPairGenerator g = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore");
        KeyGenParameterSpec.Builder b = new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_SHA256)
                .setUserAuthenticationRequired(true);   // à chaque signature
        g.initialize(b.build());
        KeyPair kp = g.generateKeyPair();
        return Base64.encodeToString(kp.getPublic().getEncoded(), Base64.NO_WRAP);
    }

    static void forget() {
        try { KeyStore ks = KeyStore.getInstance("AndroidKeyStore"); ks.load(null); ks.deleteEntry(ALIAS); } catch (Exception e) { /* rien à effacer */ }
    }

    static void sign(Activity a, String id, String challenge, Reply reply) {
        try {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore"); ks.load(null);
            PrivateKey key = (PrivateKey) ks.getKey(ALIAS, null);
            if (key == null) { reply.send(result(id, null, "aucune clé sur ce téléphone")); return; }
            Signature s = Signature.getInstance("SHA256withECDSA"); s.initSign(key);
            BiometricPrompt prompt = new BiometricPrompt.Builder(a).setTitle("ClaudyBot").setSubtitle("Confirmez avec votre empreinte")
                    .setNegativeButton("Entrer le PIN", a.getMainExecutor(), (d, w) -> reply.send(result(id, null, "annulé"))).build();
            prompt.authenticate(new BiometricPrompt.CryptoObject(s), new CancellationSignal(), a.getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
                @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult r) {
                    try {
                        Signature signed = r.getCryptoObject().getSignature();
                        signed.update(("cbr-unlock:" + challenge).getBytes("UTF-8"));
                        reply.send(result(id, Base64.encodeToString(signed.sign(), Base64.NO_WRAP), null));
                    } catch (Exception e) { reply.send(result(id, null, "signature impossible")); }
                }
                @Override public void onAuthenticationError(int code, CharSequence text) { reply.send(result(id, null, String.valueOf(text))); }
            });
        } catch (Exception e) {   // empreintes modifiées depuis l'enregistrement : la clé n'est plus valable
            reply.send(result(id, null, "empreinte à enregistrer à nouveau"));
        }
    }

    static JSONObject result(String id, String signature, String error) {
        JSONObject o = new JSONObject();
        try { o.put("id", id); if (signature != null) o.put("signature", signature); if (error != null) o.put("error", error); } catch (Exception e) { /* ignore */ }
        return o;
    }
}
