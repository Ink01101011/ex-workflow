[Guide](README.md)

# Package entry points

| Import | Contents |
|---|---|
| `ex-workflow` | core: `init`, `addItem`, `editItem`, `next`, `complete`, `decide`, `applyAction`, `validateAction`, `changeConfig`, `correctAccounting`, `clearBlocker`, `raiseBlocker`, `releaseItem`, `dropItem`, `preview`, `registerRole`, `openQuestions`, `readExt`, `writeExt`, `independenceConflicts`, `frozenChanges`, `WorkflowError`, `VERSION`, … |
| `ex-workflow/scrum` | `scrum()`, `scrumMetrics`, `dailyReport`, `closeSprint`, presets |
| `ex-workflow/kanban` | `kanban()`, `board`, `kanbanMetrics`, `opsReport`, `riskReport`, `cadencesDue`, `DEFAULT_COLUMNS`, presets |
| `ex-workflow/waterfall` | `waterfall()`, `phaseReport`, `traceabilityMatrix`, `waterfallMetrics`, `baselinePhase`, `reopenPhases`, presets |
| `ex-workflow/investigation` | `investigation()`, `validateInvestigationConfig`; types `InvestigationConfig`, `InvestigationState`, `InvestigationRound`, `InvestigationConclusion`, `Hypothesis`, `Experiment`, `Observation`, `BeliefUpdate` |
| `ex-workflow/experimentation` | `experimentation()`, `validateExperimentationConfig`, `experimentationCeremonies`, `experimentationMetrics`, `experimentationReport`, `experimentationRoles`, `experimentationRules`, `experimentationStages`; types `ExperimentationConfig`, `ExperimentationState`, `ExperimentCandidate` |
| `ex-workflow/drive` | `drive()`, `driveBrief`, `validateDriveConfig`, `assertId`; types `DriveConfig`, `ResolvedDriveConfig`, `DriveFacts`, `DriveWorkflow`, `DriveBrief`, `DriveJob`, `DriveState`, `DriveUnit`, `NewDriveUnit`, `DriveAccounting`, `DriveRun`, `RunFacts` |
| `ex-workflow/drive-import` | `importDrive`; types `DriveImport`, `ImportedUnit`, `ImportedRun`, `ImportedHandoff`, `ImportedLesson`, `ImportedQuestion` |
| `ex-workflow/registry` | `registerMethodology`, `methodologyFactory`, `registeredMethodologies` (five built-ins pre-registered); types `MethodologyFactory`, `MethodologyRegistry` |
| `ex-workflow/policies` | `withRiskGate`, `recordRiskAssessment`, `riskEscalation`, `DEFAULT_RISK_TABLE`, `withContextGrounding`, `recordContextSnapshot`, `recordRepoChange`, `contextOf`, `contextGroundedViolations`, `compareRuns`; types `RiskLevel`, `RiskTable`, `RiskAssessmentData`, `RiskAssessmentInput`, `RiskGateOptions`, `ContextGroundingOptions`, `ContextSnapshotInput`, `RepoChangeInput`, `CompareRunsOptions`, `RunRecord`, `RunMetrics`, `VariantResult`, `RunComparison` (`ContextAssumption`, `ContextSnapshotData` and `BriefContext` come from the root entry) |
| `ex-workflow/adapters` | `loadState`, `saveState`, `saveBrief`, `saveHandoff`, `withStateLock`, `WORKFLOW_DIR` |
| `ex-workflow/schema` | the eleven schema documents, `validate`, `assertValid` |
| `ex-workflow/cli` | `runCommand`, `parseArgs`, `USAGE`: the `exwf` command as a library |
| `ex-workflow/types` | every public type |
| `ex-workflow/integrated` | **experimental**: `runIntegrated`, `recoverIntegrated`, `answerPending`, `cancelAttempt`, `requestEffect`, `authorizeEffect`, `revokeGrant`, `verifyAgain`, `recordArtifact`, `fileStore`, `nodeClock`, `nodeIds`, `nodeDigest`, `CONTRACT_VERSION`; the port types of a host ([the integrated runtime](integrated.md)) |
| `ex-workflow/profiles` | **experimental**: `withProfiles`, `readProfile`, `resolvePlan`, `recordPlan`, `planOf`, `planView`, `profilePasses`, `profileGuard`, `tightenPolicy`, `profileSchema`, `resolvedPlanSchema`, `recordDispatch`, `recordSubject`, `acceptExecution` ([practice profiles](profiles.md)); `withPromotion`, `promotionOptions`, `readCandidate`, `candidateText`, `versionText`, `recordBaseline`, `recordCandidate`, `dryRun`, `impactView`, `candidateView`, `approveCandidate`, `revokeApproval`, `activateCandidate`, `rollBack`, `withdrawVersion`, `removeVersion`, `bindingFor` ([promotion](promotion.md)) |

Each entry ships ESM, CommonJS and `.d.ts`. Core plus one of the five methodologies is about 68–83 kB minified; core plus `drive` is about 121 kB (`size-budget.json`). `ex-workflow/integrated` and `ex-workflow/profiles` carry their own copy of what they need and share it with each other: about 324 kB and 159 kB minified, about 410 kB for both; they take `WorkflowError` from the root entry, so `instanceof` works.
