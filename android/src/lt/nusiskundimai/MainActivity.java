package lt.nusiskundimai;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;

/** Ta pati programėlė kaip nusiskundimai/, tik failai įdėti į APK, o laiškas atidaromas su prisegtomis nuotraukomis. */
public class MainActivity extends Activity {
    // Android tam skirtas domenas: https reikia kamerai ir duomenų saugyklai, į tinklą nesikreipiama
    private static final String ORIGIN = "https://appassets.androidplatform.net/";
    private static final int PICK = 1, SHOOT = 2, SCAN_PERMISSION = 3, SHOOT_PERMISSION = 4;

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest scanRequest;
    private File shot;
    private final long created = SystemClock.elapsedRealtime();

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        web.setWebViewClient(new Files());
        web.setWebChromeClient(new Chrome());
        web.addJavascriptInterface(new Bridge(), "Native");
        web.loadUrl(ORIGIN + "index.html");
    }

    @Override protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }

    @Override public void onBackPressed() {
        web.evaluateJavascript("window.onBack ? onBack() : false", r -> { if (!"true".equals(r)) finish(); });
    }

    /** Puslapio failai iš APK. */
    private class Files extends WebViewClient {
        @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
            String url = req.getUrl().toString();
            if (!url.startsWith(ORIGIN)) return null;
            String name = req.getUrl().getPath().substring(1);
            try {
                return new WebResourceResponse(mime(name), "utf-8", getAssets().open(name));
            } catch (IOException e) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, new ByteArrayInputStream(new byte[0]));
            }
        }
        // Trūkstant atminties Android gali sustabdyti naršyklės variklį. Juodraštis išsaugotas, tad ekraną atkuriame.
        @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            if (isFinishing()) return true;
            // Jei nulūžo vos pasileidęs, kartoti beprasmiška
            if (SystemClock.elapsedRealtime() - created > 10000) recreate();
            else { say("Neveikia „Android System WebView“. Atnaujinkite ją „Google Play“ parduotuvėje."); finish(); }
            return true;
        }
        @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
            return !req.getUrl().toString().startsWith(ORIGIN);
        }
    }

    private static String mime(String name) {
        if (name.endsWith(".html")) return "text/html";
        if (name.endsWith(".js")) return "text/javascript";
        if (name.endsWith(".css")) return "text/css";
        if (name.endsWith(".png")) return "image/png";
        return "application/json";
    }

    private class Chrome extends WebChromeClient {
        @Override public void onPermissionRequest(PermissionRequest req) {
            boolean video = false;
            for (String r : req.getResources()) video |= PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r);
            if (!video) { req.deny(); return; }
            if (hasCamera()) { grant(req); return; }
            scanRequest = req;
            requestPermissions(new String[] {Manifest.permission.CAMERA}, SCAN_PERMISSION);
        }

        @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
            finishFiles(null);
            fileCallback = cb;
            new AlertDialog.Builder(MainActivity.this)
                .setItems(new String[] {"Fotografuoti", "Pasirinkti iš galerijos"}, (d, i) -> { if (i == 0) shoot(); else pick(); })
                .setOnCancelListener(d -> finishFiles(null))
                .show();
            return true;
        }

        @Override public boolean onJsConfirm(WebView v, String url, String msg, JsResult r) {
            new AlertDialog.Builder(MainActivity.this).setMessage(msg)
                .setPositiveButton("Taip", (d, i) -> r.confirm())
                .setNegativeButton("Ne", (d, i) -> r.cancel())
                .setOnCancelListener(d -> r.cancel())
                .show();
            return true;
        }
    }

    private boolean hasCamera() {
        return checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    private static void grant(PermissionRequest r) {
        r.grant(new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE});
    }

    @Override public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        if (code == SCAN_PERMISSION && scanRequest != null) {
            if (hasCamera()) grant(scanRequest); else scanRequest.deny();
            scanRequest = null;
        }
        if (code == SHOOT_PERMISSION) {
            if (hasCamera()) shoot();
            else { say("Neleista naudoti kameros."); finishFiles(null); }
        }
    }

    /* ---------- Nuotraukos į formą ---------- */

    private void pick() {
        Intent i = new Intent(Intent.ACTION_GET_CONTENT).setType("image/*")
            .addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        startForFiles(i, PICK);
    }

    private void shoot() {
        // Manifeste nurodžius CAMERA, Android jo reikalauja ir kameros programai atidaryti
        if (!hasCamera()) { requestPermissions(new String[] {Manifest.permission.CAMERA}, SHOOT_PERMISSION); return; }
        shot = new File(PhotoProvider.dir(this), "kamera-" + System.currentTimeMillis() + ".jpg");
        Uri uri = PhotoProvider.uri(shot);
        Intent i = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        i.setClipData(ClipData.newRawUri(null, uri));
        startForFiles(i, SHOOT);
    }

    private void startForFiles(Intent i, int code) {
        try { startActivityForResult(i, code); }
        catch (ActivityNotFoundException e) { say("Telefone nėra tam tinkamos programos."); finishFiles(null); }
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        Uri[] uris = null;
        if (result == RESULT_OK && code == SHOOT && shot != null && shot.length() > 0) {
            uris = new Uri[] {PhotoProvider.uri(shot)};
        } else if (result == RESULT_OK && code == PICK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null) {
                uris = new Uri[clip.getItemCount()];
                for (int n = 0; n < uris.length; n++) uris[n] = clip.getItemAt(n).getUri();
            } else if (data.getData() != null) {
                uris = new Uri[] {data.getData()};
            }
        }
        finishFiles(uris);
    }

    private void finishFiles(Uri[] uris) {
        if (fileCallback != null) fileCallback.onReceiveValue(uris);
        fileCallback = null;
    }

    /* ---------- Laiškas ---------- */

    private class Bridge {
        @JavascriptInterface public void copy(String text) {
            runOnUiThread(() -> getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("", text)));
        }

        @JavascriptInterface public void send(String to, String subject, String body, String photosJson) {
            try {
                // Ankstesnio laiško nuotraukos nebereikalingos: pašto programa jau pasiėmė kopijas
                long old = System.currentTimeMillis() - 24 * 3600 * 1000L;
                File[] files = PhotoProvider.dir(MainActivity.this).listFiles();
                if (files != null) for (File f : files) if (f.lastModified() < old) f.delete();

                JSONArray photos = new JSONArray(photosJson);
                ArrayList<Uri> uris = new ArrayList<>();
                String stamp = Long.toString(System.currentTimeMillis(), 36);
                for (int n = 0; n < photos.length(); n++) {
                    File f = new File(PhotoProvider.dir(MainActivity.this), "nuotrauka-" + stamp + "-" + (n + 1) + ".jpg");
                    try (FileOutputStream out = new FileOutputStream(f)) {
                        out.write(Base64.decode(photos.getString(n), Base64.DEFAULT));
                    }
                    uris.add(PhotoProvider.uri(f));
                }
                runOnUiThread(() -> openMail(to, subject, body, uris));
            } catch (IOException | JSONException e) {
                runOnUiThread(() -> say("Nepavyko paruošti nuotraukų. Patikrinkite, ar telefone yra vietos."));
            }
        }
    }

    private void openMail(String to, String subject, String body, ArrayList<Uri> uris) {
        Intent mailto = new Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:"));
        Intent i = mailto;
        if (!uris.isEmpty()) {
            i = new Intent(uris.size() == 1 ? Intent.ACTION_SEND : Intent.ACTION_SEND_MULTIPLE).setType("image/jpeg");
            if (uris.size() == 1) i.putExtra(Intent.EXTRA_STREAM, uris.get(0));
            else i.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
            ClipData clip = ClipData.newRawUri(null, uris.get(0));
            for (int n = 1; n < uris.size(); n++) clip.addItem(new ClipData.Item(uris.get(n)));
            i.setClipData(clip);
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        }
        i.putExtra(Intent.EXTRA_EMAIL, new String[] {to});
        i.putExtra(Intent.EXTRA_SUBJECT, subject);
        i.putExtra(Intent.EXTRA_TEXT, body);

        // Failus priima ir „Messenger“ ar „Drive“, todėl siūlomos tik programos, mokančios ir mailto:
        PackageManager pm = getPackageManager();
        Set<String> mail = new HashSet<>();
        for (ResolveInfo r : pm.queryIntentActivities(mailto, 0)) mail.add(r.activityInfo.packageName);
        List<ResolveInfo> apps = new ArrayList<>();
        for (ResolveInfo r : pm.queryIntentActivities(i, 0)) {
            if (r.activityInfo.exported && mail.remove(r.activityInfo.packageName)) apps.add(r);
        }
        if (apps.isEmpty()) { say("Telefone nerasta pašto programa."); return; }
        if (apps.size() == 1) { start(i, apps.get(0)); return; }
        CharSequence[] names = new CharSequence[apps.size()];
        for (int n = 0; n < names.length; n++) names[n] = apps.get(n).loadLabel(pm);
        Intent chosen = i;
        new AlertDialog.Builder(this).setTitle("Kuria programa siųsti?")
            .setItems(names, (d, n) -> start(chosen, apps.get(n))).show();
    }

    private void start(Intent i, ResolveInfo app) {
        i.setComponent(new ComponentName(app.activityInfo.packageName, app.activityInfo.name));
        try { startActivity(i); } catch (ActivityNotFoundException | SecurityException e) { say("Nepavyko atidaryti pašto programos."); }
    }

    private void say(String msg) {
        Toast.makeText(this, msg, Toast.LENGTH_LONG).show();
    }
}
