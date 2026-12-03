// =========================================
// CONTROLADOR: Arrastar e soltar componentes
// Arquivo: js/presentation/controllers/DragDropController.js
// =========================================

import { FabricaDeEquipamentos, updatePortStates } from '../../infrastructure/dom/ComponentVisualFactory.js';
import { getComponentDefinition } from '../registry/ComponentDefinitionRegistry.js';
import { ComponentEventPayloads } from '../../application/events/EventPayloads.js';
import { camera } from './CameraController.js';
import { updateAllPipes } from './PipeController.js';
import { GRID_SIZE } from '../../infrastructure/dom/ComponentVisualConfig.js';

function getSelectedDragElements(fallbackElement) {
    const selectedElements = [...document.querySelectorAll('#workspace-canvas .placed-component.selected')]
        .filter((element) => element?.logica);

    if (fallbackElement.classList.contains('selected') && selectedElements.length > 1) {
        return selectedElements;
    }

    return [fallbackElement];
}

// Estado unico de arraste: os listeners de mousemove/mouseup sao registrados uma
// unica vez no document, evitando acumulo a cada componente criado (undo/importar).
const dragState = {
    isDragging: false,
    startX: 0,
    startY: 0,
    dragTargets: [],
    undoRecorded: false,
    undoManager: null
};
let globalDragListenersInstalled = false;

function handleGlobalMouseMove(e) {
    if (!dragState.isDragging) return;

    if (!dragState.undoRecorded) {
        dragState.undoManager?.record('move-components');
        dragState.undoRecorded = true;
    }

    dragState.dragTargets.forEach((target) => {
        const newX = target.initX + (e.clientX - dragState.startX) / camera.scale;
        const newY = target.initY + (e.clientY - dragState.startY) / camera.scale;
        const snappedX = Math.round(newX / GRID_SIZE) * GRID_SIZE;
        const snappedY = Math.round(newY / GRID_SIZE) * GRID_SIZE;

        target.element.style.left = `${snappedX}px`;
        target.element.style.top = `${snappedY}px`;
        target.element.logica.x = snappedX;
        target.element.logica.y = snappedY;
        target.element.logica.notify(ComponentEventPayloads.positionUpdate());
    });

    updateAllPipes();
}

function handleGlobalMouseUp() {
    if (!dragState.isDragging) return;
    dragState.isDragging = false;
    dragState.dragTargets.forEach((target) => {
        target.element.logica.x = parseInt(target.element.style.left);
        target.element.logica.y = parseInt(target.element.style.top);
        target.element.logica.notify(ComponentEventPayloads.positionUpdate());
    });
    dragState.dragTargets = [];
    dragState.undoRecorded = false;
    dragState.undoManager = null;
    updateAllPipes();
}

function ensureGlobalDragListeners() {
    if (globalDragListenersInstalled) return;
    document.addEventListener('mousemove', handleGlobalMouseMove);
    document.addEventListener('mouseup', handleGlobalMouseUp);
    globalDragListenersInstalled = true;
}

export function makeComponentDraggable(element, { undoManager } = {}) {
    ensureGlobalDragListeners();
    element.addEventListener('mousedown', e => {
        if (e.target.classList.contains('port-node')) return;
        dragState.isDragging = true;
        dragState.startX = e.clientX;
        dragState.startY = e.clientY;
        dragState.undoManager = undoManager;
        dragState.undoRecorded = false;
        dragState.dragTargets = getSelectedDragElements(element).map((targetElement) => ({
            element: targetElement,
            initX: parseInt(targetElement.style.left),
            initY: parseInt(targetElement.style.top)
        }));
    });
}

export function setupDragDrop({ undoManager } = {}) {
    const workspaceContainer = document.getElementById('workspace');
    const workspaceCanvas = document.getElementById('workspace-canvas');

    // Setup drag start para itens da paleta
    document.querySelectorAll('.palette-item').forEach(item => {
        const t = item.getAttribute('data-type');

        item.addEventListener('dragstart', (e) => {
            e.dataTransfer.setData('text/plain', t);
            const icon = item.querySelector('.palette-icon');
            if (icon) {
                e.dataTransfer.setDragImage(icon, 30, 30);
            }
        });
    });

    // Drag over e drop no workspace
    workspaceContainer.addEventListener('dragover', e => e.preventDefault());
    workspaceContainer.addEventListener('drop', e => {
        e.preventDefault();
        const t = e.dataTransfer.getData('text/plain');
        if (!t) return;

        const spec = getComponentDefinition(t);
        if (!spec) return;

        const canvasRect = workspaceCanvas.getBoundingClientRect();

        let dropX = (e.clientX - canvasRect.left) / camera.scale - (spec.w / 2);
        let dropY = (e.clientY - canvasRect.top) / camera.scale - (spec.h / 2);

        const snapX = Math.round(dropX / GRID_SIZE) * GRID_SIZE;
        const snapY = Math.round(dropY / GRID_SIZE) * GRID_SIZE;

        undoManager?.record('add-component');
        const novoVisual = FabricaDeEquipamentos.criar(t, snapX, snapY);
        workspaceCanvas.appendChild(novoVisual);
        makeComponentDraggable(novoVisual, { undoManager });

        updatePortStates();
    });
}
