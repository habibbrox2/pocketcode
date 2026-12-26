"use client";

import type { MobileScreen } from "./screen-ui";
import type { ScreenProps } from "./settings-screens";
import { AboutScreen, AppScreen, CapabilitiesScreen, LicensesScreen, MemoryScreen, MoreScreen, PersonalizeScreen, PrivacyScreen, SharingScreen, VoiceScreen, AutomationScreen } from "./settings-screens";
import { ConnectorBrowseScreen, ConnectorsScreen, ProjectsScreen } from "./project-connector-screens";
import { DashboardView } from "./dashboard-view";

export function MobileScreenHost({ screen, ...props }: ScreenProps & { screen: MobileScreen }) {
  let content;
  switch (screen) {
    case "dashboard": content = <DashboardView data={props.data} onWorkspace={props.onWorkspace} notify={props.notify} onBack={props.onBack} onOpenProvider={() => props.onOpenProvider()} />; break;
    case "connectors": content = <ConnectorsScreen {...props} />; break;
    case "connectorBrowse": content = <ConnectorBrowseScreen {...props} />; break;
    case "capabilities": content = <CapabilitiesScreen {...props} />; break;
    case "voice": content = <VoiceScreen {...props} />; break;
    case "app": content = <AppScreen {...props} />; break;
    case "personalize": content = <PersonalizeScreen {...props} />; break;
    case "memory": content = <MemoryScreen {...props} />; break;
    case "privacy": content = <PrivacyScreen {...props} />; break;
    case "sharing": content = <SharingScreen {...props} />; break;
    case "licenses": content = <LicensesScreen onBack={props.onBack} />; break;
    case "about": content = <AboutScreen onBack={props.onBack} />; break;
    case "automation": content = <AutomationScreen {...props} />; break;
    case "projects": content = <ProjectsScreen {...props} />; break;
    default: content = <MoreScreen {...props} />; break;
  }
  return <div className="native-screen-layer"><button className="native-screen-backdrop" onClick={props.onBack} aria-label="Close screen" /><section className={`native-screen native-screen-${screen}`}>{content}</section></div>;
}