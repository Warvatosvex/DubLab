package app.dublab.studio;

import android.os.Bundle;
import android.util.Log;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import java.io.IOException;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(DubPlugin.class);
        super.onCreate(savedInstanceState);
        try {
            getBridge().setWebViewClient(new FileClient(getBridge()));
        } catch (IOException e) {
            Log.w("DubLab", "Останется обычная отдача файлов", e);
        }

        // Системная «Назад» сначала закрывает панель или редактор внутри приложения.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                getBridge().getWebView().evaluateJavascript(
                    "window.dublabBack ? String(window.dublabBack()) : 'false'",
                    handled -> {
                        if (!"\"true\"".equals(handled)) moveTaskToBack(true);
                    });
            }
        });
    }
}
