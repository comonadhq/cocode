import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import {
  createContext,
  createElement,
  Fragment,
  type ReactNode,
  type Ref,
  use,
  useState,
} from "react";

interface HostProps {
  readonly ref?: Ref<HTMLDivElement>;
  readonly children?: ReactNode;
  readonly accessibilityLabel?: string;
  readonly accessibilityState?: { readonly busy?: boolean };
  readonly disabled?: boolean;
  readonly onPress?: () => void;
}

const nothing = () => undefined;
const drawNothing = () => null;
const passThrough = ({ children }: HostProps) => children;
const subscribe = () => ({ remove: nothing });

export const View = ({ ref, children, accessibilityState }: HostProps) =>
  createElement("div", { ref, "aria-busy": accessibilityState?.busy }, children);
export const Text = ({ children }: HostProps) => createElement("p", null, children);
export const Pressable = (props: HostProps) =>
  createElement(
    "button",
    {
      "aria-label": props.accessibilityLabel,
      "aria-busy": props.accessibilityState?.busy,
      disabled: props.disabled,
      onClick: () => props.onPress?.(),
    },
    props.children,
  );
export const ScrollView = ({
  children,
  refreshControl,
}: HostProps & { readonly refreshControl?: ReactNode }) =>
  createElement(Fragment, null, refreshControl, children);
export const LegendList = <Item>(props: {
  readonly data: ReadonlyArray<Item>;
  readonly keyExtractor: (item: Item) => string;
  readonly renderItem: (row: { readonly item: Item }) => ReactNode;
  readonly onEndReached?: () => void;
  readonly ListHeaderComponent?: ReactNode;
  readonly ListEmptyComponent?: ReactNode;
}) =>
  createElement(
    Fragment,
    null,
    props.ListHeaderComponent,
    props.data.length === 0 ? props.ListEmptyComponent : null,
    props.data.map((item) =>
      createElement(Fragment, { key: props.keyExtractor(item) }, props.renderItem({ item })),
    ),
    createElement(Pressable, { accessibilityLabel: "ListEnd", onPress: props.onEndReached }),
  );
export const Image = Object.assign(() => null, {
  clearDiskCache: async () => true,
  clearMemoryCache: async () => true,
});
export const selectionAsync = async () => undefined;
export const requireNativeView = () => passThrough;
export const RefreshControl = ({ onRefresh }: { readonly onRefresh: () => void }) =>
  createElement(Pressable, { accessibilityLabel: "RefreshControl", onPress: onRefresh });
export const ActivityIndicator = drawNothing;
export const Switch = drawNothing;
export const TextInput = drawNothing;
export const Platform = {
  OS: "ios",
  Version: "27.3",
  isPad: false,
  select: <Value>(options: { readonly ios?: Value; readonly default?: Value }) =>
    options.ios ?? options.default,
};
export const AppState = { currentState: "active", addEventListener: subscribe };
export const AccessibilityInfo = {
  announceForAccessibility: nothing,
  sendAccessibilityEvent: nothing,
};
export const Alert = { alert: nothing };
export const Keyboard = { dismiss: nothing };
export const Appearance = { getColorScheme: () => "light", setColorScheme: nothing };
export const BackHandler = { addEventListener: subscribe };
export const StyleSheet = { absoluteFill: {}, hairlineWidth: 1 };

export const ScrollViewMarker = passThrough;
export const FormSheet = passThrough;
export const GestureDetector = passThrough;

export const MenuView = ({
  actions,
  onPressAction,
}: {
  readonly actions: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly attributes?: { readonly disabled?: boolean };
  }>;
  readonly onPressAction: (event: { readonly nativeEvent: { readonly event: string } }) => void;
}) =>
  actions.map(({ id, title, attributes }) =>
    createElement(Pressable, {
      key: id,
      accessibilityLabel: title,
      disabled: attributes?.disabled ?? false,
      onPress: () => onPressAction({ nativeEvent: { event: id } }),
    }),
  );

const navigationState = { key: "root", index: 0, routes: [{ key: "home", name: "Home" }] };
const navigation = {
  addListener: () => nothing,
  canGoBack: () => true,
  dispatch: nothing,
  getParent: () => undefined,
  getState: () => navigationState,
  goBack: nothing,
  navigate: nothing,
  isFocused: () => true,
};
export const NavigationContext = createContext(undefined);
export const NavigationRouteContext = createContext(undefined);
export const createNavigationContainerRef = () => navigation;
const stackAction = (type: string) => (name: string, params: object) => ({
  type,
  payload: { name, params },
});
export const StackActions = { push: stackAction("PUSH"), replace: stackAction("REPLACE") };

const DeviceContext = createContext({
  animatedStyle: {},
  classStyles: {},
  colorScheme: "light",
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
  navigation,
  reducedMotion: false,
  route: { key: "screen", name: "Screen" },
  window: { width: 390, height: 844, scale: 3, fontScale: 1 },
});
export const useColorScheme = () => use(DeviceContext).colorScheme;
export const useNavigationState = <Selected>(select: (state: typeof navigationState) => Selected) =>
  select(use(DeviceContext).navigation.getState());
export const useIsFocused = () => use(DeviceContext).navigation.isFocused();
export const useNavigation = () => use(DeviceContext).navigation;
export const useResolveClassNames = () => use(DeviceContext).classStyles;
export const useRoute = () => use(DeviceContext).route;
export const useSafeAreaInsets = () => use(DeviceContext).insets;
export const useWindowDimensions = () => use(DeviceContext).window;

export const withUniwind = <Component>(component: Component) => component;
export const ScopedTheme = passThrough;
export const ScopedVariables = passThrough;
export const Uniwind = { updateCSSVariables: nothing };
export const SymbolView = drawNothing;
export const BlurView = passThrough;
export const GlassView = passThrough;
export const GlassContainer = passThrough;
export const isGlassEffectAPIAvailable = () => false;

const nativeControls = {
  generateDpopKey: async () => new Uint8Array(97).fill(4),
  dpopKeyMatches: async () => true,
  signDpop: async () => new Uint8Array(64),
};
export const requireNativeModule = () => nativeControls;
export const requireOptionalNativeModule = () => null;
export const NitroModules = { hasHybridObject: () => false };
const layoutAnimation = {
  delay: () => layoutAnimation,
  duration: () => layoutAnimation,
  easing: () => layoutAnimation,
  reduceMotion: () => layoutAnimation,
  springify: () => layoutAnimation,
  damping: () => layoutAnimation,
  stiffness: () => layoutAnimation,
};
export const FadeIn = layoutAnimation;
export const FadeOut = layoutAnimation;
export const FadeInDown = layoutAnimation;
export const FadeInUp = layoutAnimation;
export const ReduceMotion = { System: "system", Always: "always", Never: "never" };
export const Easing = {
  in: <Fn>(fn: Fn) => fn,
  out: <Fn>(fn: Fn) => fn,
  inOut: <Fn>(fn: Fn) => fn,
  cubic: nothing,
  quad: nothing,
  linear: nothing,
};
export const useReducedMotion = () => use(DeviceContext).reducedMotion;
export const useAnimatedStyle = () => use(DeviceContext).animatedStyle;
export const useSharedValue = <Value>(value: Value) => useState(() => ({ value }))[0];
export const withTiming = <Value>(value: Value) => value;
export const withSpring = <Value>(value: Value) => value;
export const makeMutable = <Value>(value: Value) => ({ value, set: nothing });
export const runOnJS = <Fn>(fn: Fn) => fn;
export default Object.assign(() => null, { expoConfig: { extra: {} }, View });
export const DeviceType = { PHONE: 1, TABLET: 2 };
export const deviceType = DeviceType.PHONE;
export const NetworkStateType = { NONE: "NONE", WIFI: "WIFI" };
export const getNetworkStateAsync = async () => ({ type: "WIFI", isConnected: true });
export const addNetworkStateListener = subscribe;

export const AndroidImportance = {};
export const getPermissionsAsync = async () => ({ granted: false });
export const addPushTokenListener = subscribe;
export const createLiveActivity = () => ({ getInstances: () => [] });

const secrets = new Map<string, string>();
export const getItemAsync = async (key: string) => secrets.get(key) ?? null;
export const setItemAsync = async (key: string, value: string) => void secrets.set(key, value);
export const deleteItemAsync = async (key: string) => void secrets.delete(key);

export const CryptoDigestAlgorithm = {
  MD5: "md5",
  SHA1: "sha1",
  SHA256: "sha256",
  SHA384: "sha384",
  SHA512: "sha512",
};
export const digest = async (algorithm: string, data: Uint8Array) =>
  NodeCrypto.createHash(algorithm).update(data).digest();
export const randomUUID = NodeCrypto.randomUUID;
export const getRandomBytes = (size: number) => new Uint8Array(NodeCrypto.randomBytes(size));

export class File {
  constructor(readonly uri: string) {}
  get exists() {
    return NodeFS.existsSync(NodeURL.fileURLToPath(this.uri));
  }
  delete() {
    NodeFS.rmSync(NodeURL.fileURLToPath(this.uri));
  }
}

export async function openDatabaseAsync() {
  const sqlite = new NodeSqlite.DatabaseSync(":memory:");
  const database = {
    execAsync: async (sql: string) => sqlite.exec(sql),
    runAsync: async (sql: string, ...values: ReadonlyArray<string | number>) =>
      sqlite.prepare(sql).run(...values),
    getFirstAsync: async (sql: string, ...values: ReadonlyArray<string | number>) =>
      sqlite.prepare(sql).get(...values),
    getAllAsync: async (sql: string, ...values: ReadonlyArray<string | number>) =>
      sqlite.prepare(sql).all(...values),
    withExclusiveTransactionAsync: (run: (transaction: unknown) => Promise<void>) => run(database),
    closeAsync: async () => sqlite.close(),
  };
  return database;
}
