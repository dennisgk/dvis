from typing import Any, Dict, Callable, Awaitable, List, Optional
import random
import time

_OUT = None
_register_message = None
_unregister_message_fn = None
_update_values = None

_states: Dict[str, "StateRef"] = {}
_callbacks: Dict[str, "CallbackRef"] = {}
_effects: Dict[str, "EffectRef"] = {}
_components: Dict[str, "ComponentRef"] = {}
_dirty_states = set()
_dirty_callbacks = set()
_flushing = False
_flush_pending = False


def _make_id(prefix: str):
    try:
        block_id = __dvis_block_id
    except Exception:
        block_id = "block"
    return f"{prefix}:{block_id}:{int(time.time()*1000)}:{random.randint(0, 1_000_000)}"


class StateRef:
    def __init__(self, value: Any):
        self.id = _make_id("state")
        self.value = value
        _states[self.id] = self
        _dirty_states.add(self.id)

    def set(self, next_value: Any):
        self.value = next_value
        _dirty_states.add(self.id)


class CallbackRef:
    def __init__(self, fn: Callable[..., Awaitable[Any]], deps: Optional[List[Any]] = None):
        self.id = _make_id("cb")
        self.fn = fn
        self.deps_raw = list(deps or [])
        self.dep_snapshot = [_dep_value(d) for d in self.deps_raw]
        self.messageId = _register_message(fn) if _register_message else None
        _callbacks[self.id] = self
        _dirty_callbacks.add(self.id)

    def refresh_if_needed(self):
        current = [_dep_value(d) for d in self.deps_raw]
        if current != self.dep_snapshot:
            old_id = self.messageId
            self.messageId = _register_message(self.fn) if _register_message else None
            self.dep_snapshot = current
            _dirty_callbacks.add(self.id)
            if old_id is not None and old_id != self.messageId:
                _unregister_message(old_id)


class EffectRef:
    def __init__(self, fn: Callable[[], Awaitable[Any]], deps: Optional[List[Any]] = None):
        self.id = _make_id("effect")
        self.fn = fn
        self.deps_raw = list(deps or [])
        self.dep_snapshot = [_dep_value(d) for d in self.deps_raw]
        self.cleanup = None
        _effects[self.id] = self

    async def refresh_if_needed(self):
        current = [_dep_value(d) for d in self.deps_raw]
        if current != self.dep_snapshot:
            if self.cleanup is not None:
                try:
                    await self.cleanup()
                except Exception:
                    pass
            try:
                result = await self.fn()
                self.cleanup = result
            except Exception:
                self.cleanup = None
            self.dep_snapshot = current


class ComponentRef:
    def __init__(self, jsx: str, props: Optional[Dict[str, Any]] = None):
        self.id = _make_id("cmp")
        self.jsx = jsx
        self.props = props or {}
        self.links: Dict[str, Any] = {}
        self.payload: Dict[str, Any] = {
            "__dvtype__": "dvreact",
            "cid": self.id,
            "jsx": self.jsx,
            "defaults": {},
            "values": {},
        }
        self._compute_values()
        _components[self.id] = self

    def _compute_values(self):
        values: Dict[str, Any] = {}
        links: Dict[str, Any] = {}
        for key, val in self.props.items():
            if isinstance(val, StateRef):
                values[key] = val.value
                links[key] = ("state", val.id)
            elif isinstance(val, CallbackRef):
                values[key] = {
                    "__dvtype__": "dvcb",
                    "id": val.id,
                    "messageId": val.messageId,
                }
                links[key] = ("callback", val.id)
            else:
                values[key] = val
        self.payload["values"] = values
        self.links = links

    def update_from_dirty(self):
        update: Dict[str, Any] = {}
        for key, (kind, ref_id) in self.links.items():
            if kind == "state" and ref_id in _dirty_states:
                ref = _states.get(ref_id)
                update[key] = ref.value if ref else None
            elif kind == "callback" and ref_id in _dirty_callbacks:
                cb = _callbacks.get(ref_id)
                current = (self.payload.get("values") or {}).get(key) or {}
                next_msg = cb.messageId if cb else None
                if current.get("messageId") != next_msg:
                    update[key] = {
                        "__dvtype__": "dvcb",
                        "id": ref_id,
                        "messageId": next_msg,
                    }
        if update:
            cur = self.payload.get("values", {})
            cur.update(update)
            self.payload["values"] = cur
        return update


def use_state(value: Any):
    ref = StateRef(value)
    return ref


def _dep_value(dep: Any):
    if isinstance(dep, StateRef):
        return ("dvstate", dep.id, dep.value)
    if isinstance(dep, CallbackRef):
        return ("dvcb", dep.id, dep.messageId)
    return ("raw", dep)


def use_callback(fn: Callable[..., Awaitable[Any]], deps: Any = None):
    return CallbackRef(fn, deps)


def use_effect(fn: Callable[[], Awaitable[Any]], deps: Any = None):
    return EffectRef(fn, deps)


def use_component(jsx: str, props: Dict[str, Any] = None):
    return ComponentRef(jsx, props)

def release_state(state: Any):
    if isinstance(state, StateRef):
        _states.pop(state.id, None)
        _dirty_states.discard(state.id)

def release_callback(cb: Any):
    if isinstance(cb, CallbackRef):
        if cb.messageId is not None:
            _unregister_message(cb.messageId)
        _callbacks.pop(cb.id, None)
        _dirty_callbacks.discard(cb.id)

async def release_effect(effect: Any):
    if isinstance(effect, EffectRef):
        if effect.cleanup is not None:
            try:
                await effect.cleanup()
            except Exception:
                pass
        _effects.pop(effect.id, None)

def release_component(comp: Any):
    if isinstance(comp, ComponentRef):
        _components.pop(comp.id, None)


def render(value: Any):
    try:
        if isinstance(value, ComponentRef):
            value = value.payload
        if _OUT is not None:
            _OUT(value)
            return None
    except Exception:
        pass
    return value


# Backward compatibility
out = render


def _set_out(fn):
    global _OUT
    _OUT = fn


def _set_bridge(register_fn, unregister_fn, update_fn):
    global _register_message, _unregister_message_fn, _update_values
    _register_message = register_fn
    _unregister_message_fn = unregister_fn
    _update_values = update_fn


def _unregister_message(msg_id: Any):
    try:
        if _unregister_message_fn is not None:
            _unregister_message_fn(msg_id)
    except Exception:
        pass


async def flush():
    global _flushing, _flush_pending
    if _flushing:
        _flush_pending = True
        return
    _flushing = True
    try:
        while True:
            _flush_pending = False
            for cb in list(_callbacks.values()):
                cb.refresh_if_needed()

            for eff in list(_effects.values()):
                await eff.refresh_if_needed()

            for cid, comp in list(_components.items()):
                update = comp.update_from_dirty()
                if update:
                    try:
                        if _update_values is not None:
                            _update_values(cid, update)
                    except Exception:
                        pass

            _dirty_states.clear()
            _dirty_callbacks.clear()

            if not _flush_pending:
                break
    finally:
        _flushing = False

    active_state_ids = set()
    active_cb_ids = set()
    for comp in _components.values():
        for _, (kind, ref_id) in (comp.links or {}).items():
            if kind == "state":
                active_state_ids.add(ref_id)
            elif kind == "callback":
                active_cb_ids.add(ref_id)

    for cb in _callbacks.values():
        for dep in cb.deps_raw:
            if isinstance(dep, StateRef):
                active_state_ids.add(dep.id)
            if isinstance(dep, CallbackRef):
                active_cb_ids.add(dep.id)

    # No automatic cleanup; explicit release_* APIs manage lifecycle.


def _unmount(cid: str):
    try:
        print(f"[dvreact] unmount {cid}")
    except Exception:
        pass
    comp = _components.pop(cid, None)
    if not comp:
        return

    # Component refs are removed; state/callback/effect lifetimes are managed elsewhere.
