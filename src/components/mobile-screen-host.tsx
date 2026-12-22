"use client";

import type { MobileScreen } from "./screen-ui";
import type { ScreenProps } from "./settings-screens";
import {
  AboutScreen, AppScreen, CapabilitiesScreen, LicensesScreen, MemoryScreen,
  MoreScreen, PersonalizeScreen, PrivacyScreen, SharingScreen, VoiceScreen,
} from "./settings-screens";
import { ConnectorBrowseScreen, ConnectorsScreen, ProjectsScreen } from "./project-connector-screens";

export function MobileScreenHost({ screen, ...props }: ScreenProps & { screen: MobileScreen }) {
  let content;
  switch (screen) {
    case "projects": content = <ProjectsScreen {...props} />; break;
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
    default: content = <MoreScreen {...props} />;
  }
  return <div className="native-screen-layer"><button className="native-screen-backdrop" onClick={props.onBack} aria-label="Close screen" /><section className={`native-screen native-screen-${screen}`}>{content}</section></div>;
}
