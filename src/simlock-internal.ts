// Simlock does not export its driver API from the package, so these imports use file paths.
// They work only with the exact Simlock version that package.json pins.
export * from "../node_modules/simlock/dist/driver-api/index.js";
export {
  encodeScreenFrame,
  encodeScreenMeta,
  SCREEN_FRAME_HEADER_BYTES,
  SCREEN_FRAME_TAG,
  ScreenNotSupportedError,
  ScreenUnavailableError,
  type ScreenCapture,
  type ScreenFeed,
  type ScreenSettings,
} from "../node_modules/simlock/dist/driver-api/io/screen/index.js";
export {
  type DeviceInput,
  type DeviceInputFactory,
  type InputMessage,
  type InputScreenConfig,
  type UnavailableDeviceInput,
} from "../node_modules/simlock/dist/driver-api/io/input/index.js";
export {
  avcDecoderConfiguration,
  NAL_TYPE_PPS,
  NAL_TYPE_SPS,
  nalType,
  splitAnnexB,
  toAvcc,
} from "../node_modules/simlock/dist/drivers/android/screen/h264.js";
