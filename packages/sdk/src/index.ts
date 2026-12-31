/**
 * @notis/sdk - The Notis App SDK
 *
 * Public API for building Notis apps. Import hooks and the provider from
 * this entrypoint. For configuration, use `@notis/sdk/config`. For the
 * Vite config builder, use `@notis/sdk/vite`.
 */

// Provider
export { NotisProvider, useNotisRuntime } from './provider';

// Hooks
export { useAction, useActionQuery } from './hooks/useAction';
export type { UseActionQueryOptions } from './hooks/useAction';
export { useNativeDocuments, useNativeCount, useNativeMutation, useNativeDelete, type NativeCountQuery, type NativeDeleteManyResult, type NativeMutationOptions } from './hooks/useNativeDocuments';
export type { NativeField, NativeFilter, NativeQuery, NativeInsert, NativeUpdate, NativeDelete, NativeMutationReceipt } from './nativeData';
export type { SpaceDatabaseCreate, SpaceResourceReference } from './space';
export type { SpaceActionTemplate, SpaceActionDescriptor, SpaceRuntimeDescriptor, SpaceActionOptions } from './space';
export type { SpaceDocumentBodyRequest, SpaceDocumentBodyRead, SpaceDocumentBodySave, SpaceDocumentBodyResult } from './space';
export { useNativeDocumentBody } from './hooks/useNativeDocumentBody';
export { useViewerRead, useViewerReadAvailable, useViewerDatabases, useViewerSkills } from './hooks/useViewerReads';
export type { UseViewerReadOptions } from './hooks/useViewerReads';
export { useViewParams, useShown, useShownAvailable, parseViewParams } from './hooks/useViewParams';
export type { ViewParams, ViewParamsOf, ViewParamChanges, SetViewParamsOptions, UseShownOptions } from './hooks/useViewParams';
export { SPACE_VIEW_SPEC_VERSION } from './space';
export type { SpaceViewParam, SpaceViewParamType, SpaceViewFilter, SpaceShows, SpaceShownDescriptor, SpaceShownOptions, SpaceShownResult,
  SpaceMemoryPolicy, SpaceMemorySnapshot, SpaceChrome, SpaceMarkdownInput } from './space';
export { SPACE_VIEWER_READ_OPERATIONS } from './space';
export { SPACE_CLOUD_COMPUTER_OPERATIONS, spaceCloudComputerAllows } from './space';
export { spaceCloudComputerAccess } from './space';
export type { SpaceCloudComputerLevel, SpaceCloudComputerOperation, SpaceCloudComputerStatus, SpaceCloudComputerRelease, SpaceCloudComputerCopy, SpaceCloudComputerRunInput,
  SpaceCloudComputerRunResult, SpaceCloudComputerUploadInput, SpaceCloudComputerUploadResult, SpaceCloudComputerTransport,
  SpaceCloudComputerDeclaration, SpaceCloudComputerService, SpaceCloudComputerJobOperation, SpaceCloudComputerJobInput,
  SpaceCloudComputerJobStatus, SpaceCloudComputerJobLogs, SpaceCloudComputerJobResult, SpaceCloudComputerLeaseInput,
  SpaceCloudComputerLeaseResult, SpaceCloudComputerFolder, JobState, SpaceCloudComputerAccessInput, SpaceCloudComputerAccessResult,
  SpaceCloudComputerMediaLink, SpaceCloudComputerFrameCode, SpaceCloudComputerTransferOperation, SpaceCloudComputerFileUpload,
  SpaceCloudComputerUploadProgress, SpaceCloudComputerFileUploadResult, SpaceCloudComputerImportInput,
  SpaceCloudComputerImportResult } from './space';
export type { SpaceViewerReadFamily, SpaceViewerReadOperation, SpaceViewerReadInput, SpaceViewerReadResult, SpaceViewerLink,
  SpaceViewerDatabase, SpaceViewerDatabaseSchema, SpaceViewerSkill, SpaceViewerSkillPage } from './space';
export type { SpaceAgentDeclaration, SpaceItemThread, SpaceAgentQueue, SpaceAgentsStatus, SpaceThreadsTransport,
  SpaceThreadItemText, SpaceThreadItemCondition, SpaceThreadItemState, SpaceThreadItemConfirm, SpaceThreadItemAction,
  SpaceThreadItemKind, SpaceThreadItem, SpaceThreadItemRun, SpaceThreadItemTransport,
  SpaceCommentSource, SpaceCommentsTransport, SpaceCommentViewer, SpaceCommentThreadRef, SpaceCommentThreadPick,
  SpaceCommentAnchor, SpaceCommentAttachment, SpaceCommentChange, SpaceCommentFile, SpaceCommentInsert, SpaceCommentMode,
  SpaceCommentNeeds, SpaceCommentPage, SpaceCommentPageKey, SpaceCommentReply, SpaceCommentRow, SpaceCommentStatus,
  SpaceCommentThreadsAnswer, SpaceCommentThreadsInput } from './space';
export { SpaceActionError, SpaceNavigationCancelled, isSpaceNavigationCancelled } from './space';
export { spaceAudience, spaceMarksEditorsOnly, publicSpaceDescriptor, withoutEditorColumns } from './space';
export type { SpaceAudience, SpaceEditorsOnly, SpaceResourceColumns, EditorOnlyColumns, AudienceRow } from './space';
export { useAudience, Editors, Public, ViewAsPublic, AUDIENCE_WORDS } from './components/Audience';
export type { UseAudienceResult, ViewAsPublicProps } from './components/Audience';
export { SpaceFileError, SPACE_FILE_EXTENSIONS, SPACE_FILE_MAX_BYTES } from './space';
export type { SpaceFileUploadInput, SpaceFileUploadResult, SpaceFileReference, SpaceFilesCheck, SpaceFilesTransport } from './space';
export type { SpaceActionFailureDetails } from './space';
export { useQuery, useQueryClient } from './hooks/useQuery';
export type { UseQueryOptions, UseQueryResult } from './hooks/useQuery';
export { createQueryClient, createPrefetchQueue, queryKey, optimisticRowState, OPTIMISTIC_ROW } from './queryCache';
export type { NotisQueryClient, QuerySnapshot, QueryFetchOptions, HiddenRecords, RowsDescriptor, RowsRead, RowChange,
  OptimisticWrite, OptimisticRowState } from './queryCache';
export { useNotis } from './hooks/useNotis';
export { useDocuments } from './hooks/useDocuments';
export type { UseDocumentsOptions, UseDocumentsResult } from './hooks/useDocuments';
export { useDatabaseSubscription } from './hooks/useDatabaseSubscription';
export type {
  UseDatabaseSubscriptionOptions,
  UseDatabaseSubscriptionResult,
} from './hooks/useDatabaseSubscription';
export { useDocument } from './hooks/useDocument';
export type { UseDocumentOptions, UseDocumentResult } from './hooks/useDocument';
export { useUpsertDocument } from './hooks/useUpsertDocument';
export type { UpsertDocumentArgs, UseUpsertDocumentResult } from './hooks/useUpsertDocument';
export { useDatabaseSchema } from './hooks/useDatabaseSchema';
export type { UseDatabaseSchemaResult } from './hooks/useDatabaseSchema';
export { useTool } from './hooks/useTool';
export type { ToolCallState, UseToolResult } from './hooks/useTool';
export { useTools } from './hooks/useTools';
export { useHandover } from './hooks/useHandover';
export type { UseHandoverResult } from './hooks/useHandover';
export { useCloudComputer } from './hooks/useCloudComputer';
export type { UseCloudComputerResult } from './hooks/useCloudComputer';
export { useConnection } from './hooks/useConnection';
export type { UseConnectionResult } from './hooks/useConnection';
export type { SpaceConnection, SpaceConnectionsTransport } from './space';
export { useVaultKey } from './hooks/useVaultKey';
export type { UseVaultKeyResult, VaultKeyStatus } from './hooks/useVaultKey';
export { MissingVaultKey } from './components/MissingVaultKey';
export type { MissingVaultKeyProps } from './components/MissingVaultKey';
export { SPACE_VAULT_KEY_NAME } from './space';
export type { SpaceVaultKeyDeclaration, SpaceVaultKeyAnswer, SpaceVaultTransport } from './space';
export { useSpaceStorage } from './hooks/useSpaceStorage';
export type { UseSpaceStorageResult } from './hooks/useSpaceStorage';
export { SpaceStorageError, SPACE_STORAGE_LIMITS } from './spaceStorage';
export type { SpaceStorageErrorCode, SpaceStorageTransport } from './spaceStorage';
export { useItemThread } from './hooks/useItemThread';
export type { UseItemThreadResult } from './hooks/useItemThread';
export { useThreadItem } from './hooks/useThreadItem';
export { useFunction, useFunctionQuery, useRemoteFunction, useRemoteFunctionQuery } from './hooks/useFunction';
export { threadHookInput, threadIdleInput, threadSettleInput, commentOptionInput } from './functions';
export type { SpaceFunctionDeclaration, SpaceFunctionHandler, SpaceFunctionContext, SpaceFunctionKind, SpaceFunctionExposure,
  SpaceFunctionRole, SpaceApiDeclaration, SpaceFunctionUses, SpaceThreadOperation, SpaceThreadHookEvent, SpaceThreadHookInput, SpaceThreadIdleInput, SpaceThreadSettleInput,
  SpaceCommentOption, SpaceCommentOptionInput, SpaceFunctionThread, SpaceFunctionThreadItem, SpaceFunctionCloudComputer, SpaceFunctionDescriptor,
  SpaceFunctionCallOptions } from './functions';
export { SPACE_WIDGET_FAMILIES, vstack, hstack, zstack, grid, gridRow, card, text, icon, bar, ring, badge, spacer, divider, timer, button, link } from './widgets';
export type { SpaceWidgetDeclaration, SpaceWidgetFamily, SpaceWidgetText, SpaceWidgetUses, SpaceWidgetContext, SpaceWidgetRenderOutput,
  SpaceWidgetNode, SpaceWidgetAction, SpaceWidgetHandler, SpaceWidgetAlignment, SpaceWidgetColorToken, SpaceWidgetBackgroundToken,
  SpaceWidgetFontStyle, SpaceWidgetFontWeight } from './widgets';
export type { UseThreadItemResult } from './hooks/useThreadItem';
export { useAgentQueue, AGENT_QUEUE_WORDS } from './hooks/useAgentQueue';
export type { UseAgentQueueResult, AgentQueueStatus } from './hooks/useAgentQueue';
export { useCloudComputerShell } from './hooks/useCloudComputerShell';
export type { UseCloudComputerShellResult } from './hooks/useCloudComputerShell';
export { useCloudComputerService, SERVICE_PULSE_MS } from './hooks/useCloudComputerService';
export type { CloudComputerServiceStatus, UseCloudComputerServiceOptions, UseCloudComputerServiceResult } from './hooks/useCloudComputerService';
export { useCloudComputerJob } from './hooks/useCloudComputerJob';
export type { UseCloudComputerJobOptions, UseCloudComputerJobResult } from './hooks/useCloudComputerJob';
export { CLOUD_COMPUTER_WORDS, cloudComputerPriceWords, formatHourlyPrice } from './cloudComputerWords';
export { useNotisNavigation } from './hooks/useNotisNavigation';
export { useNotisSettings } from './hooks/useNotisSettings';
export type { NotisSettingsTarget, UseNotisSettingsResult } from './hooks/useNotisSettings';
export { useTopBarSearch } from './hooks/useTopBarSearch';
export { useTopBarTitleLeaf } from './hooks/useTopBarTitleLeaf';
export { useBackend } from './hooks/useBackend';
export { useMultiSelect } from './hooks/useMultiSelect';
export { useCollectionInteractions, COLLECTION_ITEM_ATTRIBUTE } from './hooks/useCollectionInteractions';
export { useActiveResource } from './hooks/useActiveResource';
// ShortcutProvider is not exported here (D2): NotisProvider mounts it for every app; hosts take it from
// '@notis/sdk/interactions'.
export {
  SHORTCUT_SCOPE_PRIORITY,
  isEditableShortcutEvent,
  shortcutDisplay,
  useShortcuts,
} from './interactions/shortcuts';

// Documents & markdown
export { Markdown } from './components/Markdown';
export type { MarkdownProps } from './components/Markdown';
export { DocumentEditor } from './components/DocumentEditor';
export { DocumentPage, DocumentPageSkeleton, usePrefetchRecord } from './components/DocumentPage';
export { RecordProperties, HtmlFrame, ReportFrame, ShareControl, SpacePageFrame } from './components/RecordComponents';
export { RenderChartData } from './ui/charts/RenderChartData';
export { MarkdownEditor } from './components/MarkdownEditor';
export { NotisSelectionBoundary, NOTIS_CONTEXT_CLIPBOARD_TYPE } from './components/NotisSelectionBoundary';
export type { NotisSelectionBoundaryProps } from './components/NotisSelectionBoundary';
export {
  asRecord,
  blockNoteToPlainText,
  DOCUMENT_WORDS,
  extractRichText,
  getDocumentPreview,
  getRelationIds,
  getSecretValue,
  isPresentString,
  markdownToPlainText,
  normalizeDatabaseProperty,
  normalizeDocumentRecord,
  normalizePropertyValue,
  optionalString,
} from './documents';
export type { DocumentWordsOptions } from './documents';

// Multi-select components
export { Dialog } from './components/Dialog';
export type { DialogProps } from './components/Dialog';
export { MultiSelectActionBar } from './components/MultiSelectActionBar';
export { MultiSelectCheckbox, MultiSelectCheckbox as SelectionCheckbox } from './components/MultiSelectCheckbox';
export { MultiSelectDragOverlay, MultiSelectDragOverlay as SelectionMarquee } from './components/MultiSelectDragOverlay';
export { ShortcutHints } from './components/ShortcutHints';
export type {
  DragRect,
  MultiSelectController,
  UseMultiSelectOptions,
} from './hooks/useMultiSelect';
export type {
  MultiSelectAction,
  MultiSelectActionBarProps,
} from './components/MultiSelectActionBar';
export type { MultiSelectCheckboxProps } from './components/MultiSelectCheckbox';
export type { MultiSelectDragOverlayProps } from './components/MultiSelectDragOverlay';
export type { MultiSelectCheckboxProps as SelectionCheckboxProps } from './components/MultiSelectCheckbox';
export type { MultiSelectDragOverlayProps as SelectionMarqueeProps } from './components/MultiSelectDragOverlay';
export type { ShortcutHint, ShortcutHintsProps } from './components/ShortcutHints';
export type {
  CollectionInteractionController,
  CollectionInteractionReason,
  CollectionKeyboardShortcuts,
  CollectionNavigationContext,
  CollectionNavigationDirection,
  CollectionSelectionChange,
  SelectionMarqueeRect,
  UseCollectionInteractionsOptions,
} from './hooks/useCollectionInteractions';
export type {
  ShortcutDefinition,
  ShortcutHelpEntry,
  ShortcutScope,
  UseShortcutsOptions,
} from './interactions/shortcuts';
export type {
  CollectionAction,
  CollectionActionContext,
  CollectionActionIntent,
  ResolvedCollectionAction,
} from './interactions/actions';

// Types (re-exported for convenience)
export type {
  AppDescriptor,
  CloudComputerCliAuthFacts,
  CloudComputerFacts,
  CloudComputerSandboxFacts,
  ContextAttributeValue,
  ContextResource,
  ContextSelection,
  CollectionItem,
  CollectionItemDetail,
  DatabaseDescriptor,
  DatabaseProperty,
  DatabasePropertyOption,
  DatabasePropertyType,
  DocumentContentType,
  DocumentRecord,
  HandoverPayload,
  HandoverResult,
  NotisDocumentEditorProps,
  NotisDocumentPageProps,
  NotisDocumentPageCrumb,
  NotisDocumentPageMenuItem,
  NotisDocumentPageParts,
  NotisRecordProps,
  NotisRecordPropertiesProps,
  NotisHtmlFrameProps,
  NotisHtmlFramePresentAction,
  NotisReportFrameProps,
  NotisShareControlProps,
  NotisSpacePageFrameProps,
  NotisMarkdownEditorProps,
  NotisMarkdownEditorSavePayload,
  NotisMarkdownEditorSaveResult,
  NotisRuntime,
  RuntimeResource,
  NotisRuntimeContext,
  NotisRuntimeUI,
  QueryFilter,
  RouteDescriptor,
  SecretPropertyValue,
  SubscribeDatabaseOptions,
  ToolDescriptor,
  ToolCallOptions,
  ToolInputSchema,
} from './runtime';

export { useToolQuery } from './hooks/useToolQuery';

export { Skeleton, SKELETON_WORDS, ViewSkeleton } from './components/Skeleton';
export { isNotisSpaceSkeleton, pickSkeletonEntry, SPACE_SKELETON_SCHEMA } from './skeleton';
export type { NotisSkeletonEntry, NotisSkeletonLocale, NotisSkeletonRow, NotisSkeletonWidth, NotisSpaceSkeleton, SkeletonBone } from './skeleton';

export { useLongPressSelection } from './hooks/useLongPressSelection';
export { isInteractionElementVisible } from './interactions/visibility';

export type { AgentContextContent, AgentContextItem, ContextAttachment } from './agentContext';
export { useAgentContext } from './hooks/useAgentContext';
export { VIEW_PERIODS, isViewDate, isViewPeriod, resolveViewPeriod } from './viewPeriod';
export { journalViewParams, tasksViewParams, tasksViewFilter } from './standardViewParams';

export {
  DRIVE_MAX_BYTES,
  DriveError,
  isDriveEnvFileName,
  openDriveFile,
  uploadDriveFile,
} from './drive';
export type {
  DriveFileRecord,
  DriveStorageLike,
  DriveUploadOptions,
  DriveUploadProgress,
} from './drive';
