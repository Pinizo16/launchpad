// Tipos globales de Launchpad. La app carga <script> clásicos (sin import/export): cada módulo se publica en window.
// Solo son tipos: nada de este archivo llega al navegador.

/** Presente solo cuando los motores se cargan desde Node/Bun (pruebas y scripts). */
declare const module: any;
declare const Buffer: any;

interface Window {
  // Módulos propios
  LPAI: any;
  LPAIDocs: any;
  LPAIExt: any;
  LPAIHub: any;
  LPAIQuick: any;
  LPAITools: any;
  LPApp: any;
  LPAppearance: any;
  LPBusy: any;
  LPCalc: any;
  LPClock: any;
  LPContext: any;
  LPConvert: any;
  LPData: any;
  LPDriveBridge: any;
  LPDriveFactory: any;
  LPExt: any;
  LPFileTypes: any;
  LPFilesExt: any;
  LPFocus: any;
  LPFolderIcons: any;
  LPI18n: any;
  LPInputMd: any;
  LPMarkdown: any;
  LPMath: any;
  LPNewsFactory: any;
  LPNotesFactory: any;
  LPPalette: any;
  LPPanelFactory: any;
  LPPlanner: any;
  LPPlannerEngine: any;
  LPProtocol: any;
  LPPwa: any;
  LPSettingsFactory: any;
  LPStorageCard: any;
  LPSucrase: any;
  LPThree: any;
  LPToolArgs: any;
  LPTools: any;
  LPUpload: any;
  LPUtil: any;
  LPViewParse: any;
  LPViewer: any;
  LPVoice: any;
  LPVoiceChat: any;
  LPVoiceOrb: any;
  LPVw3d: any;
  LPVwArchive: any;
  LPVwBasic: any;
  LPVwDocs: any;
  LaunchpadLoader: any;
  __lpInstallEvt: any;
  __lpKeysBound: any;
  __muResizeT: any;
  lpShare: any;
  // Librerías de app/vendor
  XLSX: any;
  fengari: any;
  hljs: any;
  initSqlJs: any;
  mammoth: any;
  // API del navegador con prefijo o sin tipos en lib.dom
  SpeechRecognition: any;
  webkitSpeechRecognition: any;
  AudioContext: typeof AudioContext;
  webkitAudioContext: typeof AudioContext;
}

// querySelector/closest devuelven HTMLElement (o el tipo de la etiqueta): la app no consulta nodos SVG por estas vías.
type ElementoDe<K extends string> = K extends keyof HTMLElementTagNameMap ? HTMLElementTagNameMap[K] : HTMLElement;
interface ParentNode {
  querySelector<K extends string>(selectors: K): ElementoDe<K> | null;
  querySelectorAll<K extends string>(selectors: K): NodeListOf<ElementoDe<K>>;
}
interface Element {
  querySelector<K extends string>(selectors: K): ElementoDe<K> | null;
  querySelectorAll<K extends string>(selectors: K): NodeListOf<ElementoDe<K>>;
  closest<K extends string>(selector: K): ElementoDe<K> | null;
}
interface Document {
  querySelector<K extends string>(selectors: K): ElementoDe<K> | null;
  querySelectorAll<K extends string>(selectors: K): NodeListOf<ElementoDe<K>>;
}
interface DocumentFragment {
  querySelector<K extends string>(selectors: K): ElementoDe<K> | null;
  querySelectorAll<K extends string>(selectors: K): NodeListOf<ElementoDe<K>>;
}
