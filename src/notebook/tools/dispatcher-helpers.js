/**
 * @module features/tools/dispatcher-helpers
 *
 * Logica pura di routing per gli handler del dispatcher (`pointermove`, `pointerup`,
 * cursore hover): garantisce la priorità assoluta del retro-penna / gomma hardware
 * rispetto a Lazo, Testo e altri strumenti attivi.
 */

/**
 * Determina la modalità cursore in hover (quando `!state.isDrawing`).
 *
 * @returns {'eraser' | 'lasso' | 'text' | 'default'}
 */
export function resolveHoverCursorMode({
  activeTool = 'pen',
  scribbleMode = false,
  penEraserActive = false,
  isPenEraserEvent = false
} = {}) {
  if (!scribbleMode && (activeTool === 'eraser' || penEraserActive || isPenEraserEvent)) {
    return 'eraser';
  }
  if (activeTool === 'lasso') return 'lasso';
  if (activeTool === 'text') return 'text';
  return 'default';
}

/**
 * Classifica l'azione attiva durante `handlePointerMove` quando `state.isDrawing === true`.
 * Il gesto gomma (strumento gomma o retro-penna) ha sempre priorità su Lazo,
 * drag/resize selezione, forme pendenti e strumento testo.
 *
 * @returns {'eraser' | 'text' | 'pending-shape' | 'lasso-resize' | 'lasso-drag' | 'lasso' | 'ink' | 'none'}
 */
export function resolvePointerMoveAction({
  activeTool = 'pen',
  penEraserActive = false,
  gestureUsedEraser = false,
  isTextToolGesture = false,
  pendingShape = false,
  isResizingSelection = false,
  isDraggingSelection = false,
  hasCurrentStroke = false
} = {}) {
  if (gestureUsedEraser || penEraserActive || activeTool === 'eraser') {
    return 'eraser';
  }
  if (isTextToolGesture) return 'text';
  if (pendingShape) return 'pending-shape';
  if (isResizingSelection) return 'lasso-resize';
  if (isDraggingSelection) return 'lasso-drag';
  if (activeTool === 'lasso') return 'lasso';
  if (hasCurrentStroke) return 'ink';
  return 'none';
}

/**
 * Classifica l'azione conclusiva durante `handlePointerUp`.
 * I flag gomma (`penEraserActive`, `gestureUsedEraser`) vanno passati prima
 * di azzerare `state._penEraserActive`, così il rilascio del retro-penna non
 * cade mai in `endLasso` o `endInkStroke`.
 *
 * @returns {'text' | 'eraser' | 'pending-shape' | 'scribble' | 'lasso-resize' | 'lasso-drag' | 'cleanup' | 'lasso' | 'ink'}
 */
export function resolvePointerUpAction({
  activeTool = 'pen',
  penEraserActive = false,
  gestureUsedEraser = false,
  isTextToolGesture = false,
  pendingShape = false,
  scribbleMode = false,
  isResizingSelection = false,
  isDraggingSelection = false,
  isDrawing = false
} = {}) {
  if (isTextToolGesture && !gestureUsedEraser && !penEraserActive && activeTool !== 'eraser') {
    return 'text';
  }
  if (gestureUsedEraser || penEraserActive || activeTool === 'eraser') {
    return 'eraser';
  }
  if (pendingShape) return 'pending-shape';
  if (scribbleMode) return 'scribble';
  if (isResizingSelection) return 'lasso-resize';
  if (isDraggingSelection) return 'lasso-drag';
  if (!isDrawing) return 'cleanup';
  if (activeTool === 'lasso') return 'lasso';
  return 'ink';
}

/**
 * Stabilisce se un `pointermove` di stilo già in contatto con `!state.isDrawing`
 * debba recuperare l'avvio di un gesto chiamando `handlePointerDown`.
 * Va disabilitato quando lo strumento attivo è `'text'` (senza retro-penna):
 * un tap su spazio vuoto crea/conferma/deseleziona la casella impostando
 * `state.isDrawing = false`, quindi il recupero sul drag successivo
 * distruggerebbe e ricreerebbe continuamente la casella appena aperta.
 */
export function shouldRecoverPressedPenMove({
  activeTool = 'pen',
  isPenEraserEvent = false,
  utilityMode = null
} = {}) {
  if (utilityMode === 'hand' || utilityMode === 'laser') return false;
  if (activeTool === 'text' && !isPenEraserEvent) return false;
  return true;
}

