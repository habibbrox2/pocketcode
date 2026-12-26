package app.pocketharness.claude;

import android.os.Bundle;
import app.pocketharness.claude.backup.BackupRuntime;
import app.pocketharness.claude.local.LocalServer;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        LocalServer.INSTANCE.start(getApplicationContext());
        registerPlugin(AppLockPlugin.class);
        registerPlugin(MediaPermissionsPlugin.class);
        registerPlugin(DeviceSpeechPlugin.class);
        registerPlugin(DeviceBackupPlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onStop() {
        super.onStop();
        BackupRuntime.INSTANCE.flush();
    }
}
