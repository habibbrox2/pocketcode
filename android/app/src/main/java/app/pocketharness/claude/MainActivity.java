package app.pocketharness.claude;

import android.os.Bundle;
import app.pocketharness.claude.local.LocalServer;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        LocalServer.INSTANCE.start(getApplicationContext());
        registerPlugin(AppLockPlugin.class);
        registerPlugin(MediaPermissionsPlugin.class);
        registerPlugin(DeviceSpeechPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
