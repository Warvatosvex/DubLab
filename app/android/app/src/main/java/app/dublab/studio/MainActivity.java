package app.dublab.studio;

import android.os.Bundle;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(DubPlugin.class);
        super.onCreate(savedInstanceState);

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
