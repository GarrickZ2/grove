//! The sandboxed side: one process per call, running one function of an App's
//! `server/index.js` in QuickJS. It holds no authority. Everything it can do
//! is a JSON line to Grove on stdout, answered on stdin.

use rquickjs::{
    promise::MaybePromise, CatchResultExt, Context, Function, Module, Object, Runtime, Value as Js,
};
use serde_json::{json, Value};
use std::cell::Cell;
use std::io::{BufRead, Write};
use std::rc::Rc;
use std::time::{Duration, Instant};

/// Hidden argument that turns the Grove binary into a runner.
pub const ARG: &str = "__app-runner";
const MEMORY_MAX: usize = 64 << 20;
const STACK_MAX: usize = 512 << 10;

/// Give up everything the process does not need. Called before any App code
/// is read, so taking over the JavaScript engine gains nothing.
#[cfg(target_os = "macos")]
fn lock_down() -> bool {
    use std::ffi::{c_char, c_int};
    extern "C" {
        // Deprecated by Apple in favor of App Sandbox, which needs a signed
        // bundle with entitlements; still what command-line tools use.
        fn sandbox_init(profile: *const c_char, flags: u64, error: *mut *mut c_char) -> c_int;
    }
    let mut error = std::ptr::null_mut();
    unsafe { sandbox_init(c"(version 1)(deny default)".as_ptr(), 0, &mut error) == 0 }
}

/// Linux and Windows have no system sandbox here yet: QuickJS itself offers
/// no files, network or processes. That is enough for the user's own Apps,
/// not for strangers, so sharing must stay off there until it exists.
#[cfg(not(target_os = "macos"))]
fn lock_down() -> bool {
    true
}

#[cfg(unix)]
fn limit_process() {
    unsafe {
        for fd in 3..1024 {
            libc::close(fd);
        }
        let none = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        libc::setrlimit(libc::RLIMIT_CORE, &none);
        libc::setrlimit(libc::RLIMIT_FSIZE, &none);
        let cpu = libc::rlimit {
            rlim_cur: 10,
            rlim_max: 10,
        };
        libc::setrlimit(libc::RLIMIT_CPU, &cpu);
    }
}

#[cfg(not(unix))]
fn limit_process() {}

fn send(line: &str) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

fn receive() -> String {
    let mut line = String::new();
    if std::io::stdin().lock().read_line(&mut line).unwrap_or(0) == 0 {
        std::process::exit(0);
    }
    line
}

const PRELUDE: &str = include_str!("assets/prelude.js");

pub fn main() -> ! {
    // The test harness has written half a line by now.
    #[cfg(test)]
    send("");
    limit_process();
    let runtime = Runtime::new().expect("JavaScript runtime");
    runtime.set_memory_limit(MEMORY_MAX);
    runtime.set_max_stack_size(STACK_MAX);
    let context = Context::full(&runtime).expect("JavaScript context");
    if !lock_down() {
        send(r#"{"fail":"The sandbox could not be set up on this computer"}"#);
        std::process::exit(1);
    }
    send(r#"{"ready":true}"#);
    let request: Value = serde_json::from_str(&receive()).unwrap_or_default();

    #[cfg(test)]
    if let Some(probe) = request["source"]
        .as_str()
        .and_then(|s| s.strip_prefix("//native "))
    {
        super::tests::native(probe);
    }

    // Time spent waiting for Grove does not count against the App.
    let deadline = Rc::new(Cell::new(
        Instant::now() + Duration::from_millis(request["ms"].as_u64().unwrap_or(2000)),
    ));
    let limit = deadline.clone();
    runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() > limit.get())));

    let outcome = context.with(|ctx| run(&ctx, &request, deadline));
    match outcome {
        Ok(result) => send(&format!("{{\"done\":{result}}}")),
        Err((error, user)) => send(&json!({ "fail": error, "user": user }).to_string()),
    }
    std::process::exit(0)
}

/// What went wrong, and whether the App means the user to read it.
type Failure = (String, bool);

fn run(
    ctx: &rquickjs::Ctx<'_>,
    request: &Value,
    deadline: Rc<Cell<Instant>>,
) -> Result<String, Failure> {
    let caught = |error: rquickjs::CaughtError| describe(&error);
    let host = Function::new(ctx.clone(), move |message: String| -> String {
        let asked = Instant::now();
        send(&message);
        let reply = receive();
        deadline.set(deadline.get() + asked.elapsed());
        reply
    })
    .catch(ctx)
    .map_err(caught)?;
    let make_context: Function = ctx.eval(PRELUDE).catch(ctx).map_err(caught)?;

    let source = request["source"].as_str().unwrap_or("");
    let (module, loaded) = Module::declare(ctx.clone(), "server/index.js", source)
        .catch(ctx)
        .map_err(caught)?
        .eval()
        .catch(ctx)
        .map_err(caught)?;
    loaded.finish::<()>().catch(ctx).map_err(caught)?;
    let functions: Object = module.get("default").map_err(|_| {
        let shape = "server/index.js must `export default { ...functions }`";
        (shape.to_string(), false)
    })?;

    let Some(name) = request["function"].as_str() else {
        // Only checking that the code loads: report what it offers.
        let mut names = Vec::new();
        for key in functions.keys::<String>().flatten() {
            if functions
                .get::<_, Js>(&key)
                .is_ok_and(|value| value.is_function())
            {
                names.push(key);
            }
        }
        return Ok(json!(names).to_string());
    };
    let known = functions.keys::<String>().flatten().any(|key| key == name);
    let function: Function = known
        .then(|| functions.get(name).ok())
        .flatten()
        .ok_or_else(|| (format!("server/index.js has no function `{name}`"), false))?;
    let parse = |value: &Value| ctx.json_parse(value.to_string()).catch(ctx).map_err(caught);
    let context: Js = make_context
        .call((
            host,
            parse(&request["user"])?,
            parse(&request["folders"])?,
            parse(&request["access"])?,
            request["elevated"] == true,
        ))
        .catch(ctx)
        .map_err(caught)?;
    let result: MaybePromise = function
        .call((context, parse(&request["args"])?))
        .catch(ctx)
        .map_err(caught)?;
    let result: Js = result.finish().catch(ctx).map_err(caught)?;
    let json = ctx.json_stringify(result).catch(ctx).map_err(caught)?;
    match json {
        Some(text) => text.to_string().map_err(|error| (error.to_string(), false)),
        None => Ok("null".into()),
    }
}

/// The message the page and the Agent see. A `UserError` is only its message;
/// anything else carries where it happened.
fn describe(error: &rquickjs::CaughtError) -> Failure {
    if let rquickjs::CaughtError::Exception(exception) = error {
        let name: String = exception.get("name").unwrap_or_default();
        if name == "UserError" {
            return (exception.message().unwrap_or_default(), true);
        }
    }
    (explain(error), false)
}

fn explain(error: &rquickjs::CaughtError) -> String {
    if let rquickjs::CaughtError::Exception(exception) = error {
        let message = exception.message().unwrap_or_default();
        if message == "interrupted" {
            return "Stopped: it ran for more than 2 seconds".into();
        }
        if message == "out of memory" {
            return "Stopped: it used more than 64 MB of memory".into();
        }
        let stack = exception.stack().unwrap_or_default();
        let place = stack
            .lines()
            .map(str::trim)
            .find(|line| line.contains("server/index.js"));
        return match place {
            Some(place) => format!("{message} ({place})"),
            None => message,
        };
    }
    error.to_string().trim().to_string()
}
