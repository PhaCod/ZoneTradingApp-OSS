export const assistantEn = {
  assistantTradingTab: 'ZoneTrading AI',
  assistantPersonalTab: 'Personal AI',
  assistantModes: 'AI mode',
  assistantProviderContextLimit:
    'Workspace data exceeds the provider’s current token limit. Show a smaller candle range or fewer charts, or use an API account with a higher limit. The request was not retried.',
  assistantContextLimit:
    'The workspace exceeds the AI input budget. Reduce the context or ask the server administrator to raise the budget.',
  assistantTradingNotConfigured:
    'ZoneTrading AI is not ready. Use Personal AI or check the server.',
  assistantHistoryUnavailable: 'The previous request did not return a complete response.',
  assistantTradingBusy: 'Another request is running. Stop it or wait a moment.',
  assistantTradingConfigError:
    'The server AI configuration needs attention. Personal AI remains available.',
  assistantNewConversation: 'New conversation',
  assistantHistory: 'Conversation history',
  assistantNoHistory: 'New conversations keep recent chats here for this page session.',
  assistantSources: 'Knowledge sources',
  assistantCopy: 'Copy response',
  assistantCopied: 'Copied',
  assistantRegenerate: 'Regenerate response',
  assistantTitle: 'Zone AI',
  assistantConnection: 'AI connection',
  assistantProvider: 'Provider',
  assistantKeyPlaceholder: 'Enter your API key',
  assistantApiKey: 'API key',
  assistantModel: 'Model ID',
  assistantModelPlaceholder: 'Enter a model ID or load available models',
  assistantAvailableModels: 'Available models',
  assistantLoadModels: 'Load models',
  assistantLoadingModels: 'Loading…',
  assistantKeyPrivacy:
    'Keys stay in this page session. Core forwards requests to the selected provider without saving your key.',
  assistantRequestFailed: 'The AI request failed. Check your connection and try again.',
  assistantNeedConnection: 'Enter your API key and model before sending.',
  assistantInvalidResponse:
    'The model returned an unsupported proposal. Try a clearer request or another model.',
  assistantThinking: 'Analyzing your request…',
  assistantCompiling: 'Checking Pine in the local Worker…',
  assistantRepairing: 'Repairing Pine from compiler feedback',
  assistantContextChanged:
    'The active chart changed. Ask again on this chart before applying.',
  assistantCodeChanged:
    'Your editor changed since this request. Copy the proposal manually or ask again to avoid replacing newer edits.',
  assistantDrawingChanged:
    'A target drawing changed or is locked. Ask again with the current chart.',
  assistantInvalidDrawing: 'The drawing proposal is missing valid time/price anchors.',
  assistantInvalidAnchor:
    'The AI point does not match the selected candle data. Ask again for a chart-based drawing.',
  assistantDrawingProposal: 'Chart drawings',
  assistantApplyDrawings: 'Apply drawings',
  assistantApplied: 'Applied',
  assistantUndo: 'Undo chart edits',
  assistantCompileFailed: 'Needs correction',
  assistantViewCode: 'View Pine source',
  assistantUseCode: 'Use in editor',
  assistantRepair: 'Repair with AI',
  assistantAnalyze: 'Analyze across the workspace',
  assistantMarkLevels: 'Mark support and resistance',
  assistantWritePine: 'Create a Pine indicator',
  assistantFixPine: 'Fix this Pine script and its compiler errors',
  assistantClose: 'Close AI assistant',
  assistantContextHint: 'Chart context',
  assistantConversation: 'AI conversation',
  assistantWelcome: 'Build on your chart.',
  assistantPrompt: 'Message AI',
  assistantPromptPlaceholder:
    'Ask about the chart, draw a level, or describe your indicator…',
  assistantStop: 'Stop AI request',
  assistantSend: 'Send message',
  assistantConnectTitle: 'Connect your AI',
  assistantAutoModels: 'Models load automatically after you enter a key.',
  assistantModelsNeedKey: 'Enter a key to discover available models.',
  assistantChooseModel: 'Choose a model',
  assistantSearchModels: 'Search models',
  assistantNoModels:
    'No matching chat models. Try another search or enter an ID manually.',
  assistantManualModel: 'Advanced · Enter a model ID',
  assistantModelsTruncated:
    'The provider list was capped. You can enter another model ID below.',
  assistantWorkspaceContext: 'Workspace context',
  assistantProviderUnavailable:
    'The AI service or model is temporarily unavailable. Try again later or choose another model. This response does not mean your API key is invalid.',
  assistantModelsTimedOut:
    'Loading models took too long. Check the Core/provider or tunnel connection, then reload the model list. No AI analysis request was sent.',
  assistantTimedOut:
    'The AI provider or gateway took too long to respond. No changes were applied. Try again later, choose another model, or send a smaller analysis request.',
  assistantQuotaExceeded:
    'API credits or spending quota are exhausted. Check API billing and project limits. Switching models may not resolve this.',
  assistantRateLimited:
    'The provider is limiting requests. Wait before trying again. If this persists, check the provider usage limits.',
  assistantRetryAfter: 'Retry after',
  assistantKeyRejected: 'The API key was rejected. Check the key and its project.',
  assistantAccessDenied:
    'Access was denied. Check key permissions, project settings and region restrictions.',
  assistantModelUnavailable:
    'This model is unavailable to your key and has been hidden from the list. Choose another model.',
  assistantProviderRejected:
    'The provider rejected this request. Check model compatibility and your API settings.',
  assistantMoreModels: 'Load more models',
  assistantModelAccessHint:
    'Filtered for chat compatibility. Listing models does not check credits or inference quota. No paid test calls are made.',
  assistantVerifiedOnly: 'Only successfully used models',
  assistantModelVerified: 'Successfully used',
  assistantNoVerifiedModels:
    'No model has replied successfully in this page session yet. Turn this filter off to choose a chat model.',
  assistantClearAiDrawings: 'Clear AI drawings',
  assistantTooManyDrawings:
    'The proposal has too many drawings. Ask for the most important levels only.',
  assistantDrawingsScreened:
    'Some proposed drawings were removed because the chart data does not support them.',
  assistantPineChecking: 'Checking…',
  assistantPineValidated:
    'Compiled and test-run on this chart’s candles in the Pine Worker.',
  assistantPineCompileOnly:
    'Compiled in the Pine Worker; no chart candles were available for a test run.',
  assistantPineEmptyOutput:
    'The test run drew nothing on the captured candles; long lookbacks or rare signals may need more history.',
  assistantPineAutoFixed: 'Corrected automatically before the check:',
  assistantPineRepaired: 'Passed after {count} automatic AI repair(s).',
  assistantPineRepairsExhausted:
    'Still failing after {count} automatic AI repair(s); the limit is two.',
  assistantPineNotApplicable:
    'A script that fails the check cannot be added to the chart. Use Repair with AI or edit it.',
};
