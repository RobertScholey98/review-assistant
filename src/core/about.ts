/** Installation details shown in Settings. */
export type AppAbout = {
  readonly privateRuntime?: boolean;
  readonly version: string;
  /** process.platform, for the shortcuts' modifier names. */
  readonly platform: string;
  /** REVIEW_HOME, or the per-user app data folder. */
  readonly home: string;
  /** The `review` command's launcher in this install. */
  readonly cli: string;
};

/** Only the app data folder is accessible from Settings. */
export const OPEN_HOME_PATH = "/open-folder/home";
