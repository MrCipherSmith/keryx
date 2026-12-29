//! Whether the tool call this thread works on is still wanted. The agent's side gives a call up after a
//! while of its own (`notifications/cancelled`); what it takes for undone must not be done later, when
//! the user answers a question that is still open, say.

use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

thread_local! {
    static CALL: RefCell<Option<Arc<AtomicBool>>> = const { RefCell::new(None) };
    static STOP: RefCell<Option<(u64, Arc<AtomicBool>)>> = const { RefCell::new(None) };
}

/// Do `f` as the call that `cancelled` ends.
pub fn during<T>(cancelled: Arc<AtomicBool>, f: impl FnOnce() -> T) -> T {
    CALL.with(|c| *c.borrow_mut() = Some(cancelled));
    let done = f();
    CALL.with(|c| *c.borrow_mut() = None);
    done
}

/// Do `f`, the run `run`, which the user can stop with `stop`.
pub fn stoppable<T>(run: u64, stop: Arc<AtomicBool>, f: impl FnOnce() -> T) -> T {
    STOP.with(|s| *s.borrow_mut() = Some((run, stop)));
    let done = f();
    STOP.with(|s| *s.borrow_mut() = None);
    done
}

/// The user has stopped what this thread does.
pub fn stopped() -> bool {
    STOP.with(|s| s.borrow().as_ref().is_some_and(|(_, s)| s.load(Ordering::SeqCst)))
}

/// The run this thread is in that the user can stop.
pub fn run() -> Option<u64> {
    STOP.with(|s| s.borrow().as_ref().map(|(run, _)| *run))
}

/// Fails once the call was given up or the user stopped it; never outside a call.
pub fn check() -> Result<(), String> {
    if stopped() {
        return Err("The user stopped it; nothing more was done".into());
    }
    match CALL.with(|c| c.borrow().as_ref().is_some_and(|c| c.load(Ordering::SeqCst))) {
        true => Err("The call was given up; nothing more was done".into()),
        false => Ok(()),
    }
}
