# Java for Backend Interviews: From Node.js to Product-Company Ready

You already build backends in Node.js. This guide takes you from there to the Java a product company expects: the language, collections, concurrency, the JVM, Spring Boot and JPA. Every chapter is short reading, runnable code and the interview questions that chapter unlocks.

> 💡 **How to use it**: read one chapter, type the code yourself, then answer its interview questions **out loud** before you open the answers. The ⭐ marks the questions that come up again and again in product-company backend rounds: learn those first.

Three markers you'll see:

- **🟢 Node.js bridge**: how the idea maps to what you already know.
- **🎯 Say this in the interview**: the one-line answer an interviewer wants to hear.
- **⚠️ Trap**: the mistake that costs candidates the round.

## Your 8-week plan

| Week | Chapters | Done when | Status |
| --- | --- | --- | --- |
| 1 | 1. Java for a Node.js developer · 2. Strings, equality and memory basics | You can explain `==` vs `equals` and the String pool | ⏳ Pending |
| 2 | 3. Object-oriented Java · 4. Exceptions · 5. Generics | You can write a small class hierarchy with an interface and a custom exception | ⏳ Pending |
| 3 | 6. Collections and HashMap internals · 7. Streams and lambdas | You can draw how `HashMap.put` works, and solve 10 DSA problems in Java | ⏳ Pending |
| 4 | 8. Concurrency · 9. The JVM, memory and garbage collection | You can explain `volatile`, a thread pool and G1 without notes | ⏳ Pending |
| 5 | 10. Modern Java · 11. Maven and testing | Your project builds with Maven and has JUnit tests | ⏳ Pending |
| 6 | 12. Spring Boot core · 13. Building a REST API | The capstone's endpoints work, with validation and errors | ⏳ Pending |
| 7 | 14. Data with JPA and transactions · 15. Production Spring | The capstone saves to PostgreSQL and runs in Docker | ⏳ Pending |
| 8 | 16. Microservices with Spring · 17. Capstone · 18. Interview playbook | The capstone is deployed, and you've done 2 mock interviews | ⏳ Pending |

What "interview ready" means at a big product company:

```mermaid
flowchart LR
  A["DSA round<br/>(any language,<br/>Java idioms help)"] --> B["Java / backend<br/>fundamentals<br/>Ch 1–11"]
  B --> C["Spring + data<br/>Ch 12–16"]
  C --> D["System design<br/>(Structura topics)"]
  D --> E["Project deep-dive<br/>Ch 17 capstone"]
```

## Chapter 1: Java for a Node.js developer

### 1.1 The big differences, in one table

| Topic | Node.js | Java |
| --- | --- | --- |
| Typing | Dynamic (TypeScript adds static types at build time) | Static, checked by the compiler, and kept at runtime |
| Running code | V8 compiles JavaScript as it runs | `javac` compiles `.java` to bytecode (`.class`); the JVM runs it and compiles hot code to machine code |
| Concurrency | One thread runs your code; an event loop handles I/O | Many threads run your code at once; you share memory and must make it safe |
| Packages | npm, `package.json` | Maven or Gradle, `pom.xml` / `build.gradle` |
| Web framework | Express, NestJS | Spring Boot |
| Null | `undefined` and `null` | Only `null`, and `NullPointerException` when you use it |
| Numbers | One `number` type (64-bit float), plus `BigInt` | `int`, `long`, `double`… plus `BigDecimal` for money |

**🟢 Node.js bridge:** NestJS borrowed most of its ideas from Spring: modules, decorators like `@Controller`, dependency injection. If you know NestJS, Spring will feel familiar.

### 1.2 JDK, JRE and JVM

- The **JVM** (Java Virtual Machine) runs bytecode. It is what makes Java "write once, run anywhere": the same `.class` file runs on Linux, Windows or a Mac.
- The **JRE** (Java Runtime Environment) is the JVM plus the standard library: enough to run Java.
- The **JDK** (Java Development Kit) is the JRE plus tools: `javac` (compiler), `jshell`, `jstack`, `jcmd`. You install the JDK.

```mermaid
flowchart LR
  S["Order.java<br/>(source)"] -->|javac| B["Order.class<br/>(bytecode)"]
  B -->|"class loader"| J["JVM"]
  J --> I["Interpreter<br/>(runs it at once)"]
  J --> JIT["JIT compiler<br/>(hot methods → machine code)"]
```

**Which version?** Java 25 is the current long-term-support (LTS) release, from September 2025; the LTS releases are 8, 11, 17, 21 and 25, and the next planned one is Java 29 in September 2027. Learn on **Java 21 or 25**. Many companies still run 17 or even 8, so know what changed since then (Chapter 10).

### 1.3 Your first program

```java
public class Hello {
    public static void main(String[] args) {
        String name = args.length > 0 ? args[0] : "Himanshu";
        System.out.println("Hello, " + name);
    }
}
```

```bash
javac Hello.java      # makes Hello.class
java Hello Asha       # prints: Hello, Asha
java Hello.java Asha  # Java 11+: compile and run a single file in one step
```

- Every piece of code lives inside a **class**. The file name must match the public class: `Hello.java`.
- `public static void main(String[] args)` is the entry point. `static` means it belongs to the class, so the JVM can call it without creating an object.
- `args` holds the command-line arguments, like `process.argv.slice(2)` in Node.js.

### 1.4 Types: primitives and objects

Java has 8 **primitive** types, stored as plain values, and everything else is an **object** (a reference to something on the heap).

| Primitive | Size | Range or use | Wrapper class |
| --- | --- | --- | --- |
| `byte` | 8 bits | −128 to 127 | `Byte` |
| `short` | 16 bits | −32,768 to 32,767 | `Short` |
| `int` | 32 bits | about ±2.1 billion | `Integer` |
| `long` | 64 bits | about ±9.2 × 10^18 | `Long` |
| `float` | 32 bits | about 7 decimal digits | `Float` |
| `double` | 64 bits | about 15 decimal digits | `Double` |
| `char` | 16 bits | one UTF-16 character | `Character` |
| `boolean` | (not fixed) | `true` / `false` | `Boolean` |

- Collections can't hold primitives, so Java wraps them: `List<Integer>`, not `List<int>`. Turning `int` into `Integer` automatically is **autoboxing**; the reverse is **unboxing**.
- ⚠️ **Trap:** unboxing a `null` `Integer` throws `NullPointerException`: `int n = map.get("missing");` crashes.
- ⚠️ **Trap:** `int` overflows silently: `Integer.MAX_VALUE + 1` is `-2147483648`. Use `long`, or `Math.addExact` to get an exception instead.
- **Money:** never `double`. `0.1 + 0.2` is `0.30000000000000004`. Use `BigDecimal` (built from a `String`: `new BigDecimal("0.10")`) or store paise in a `long`.

### 1.5 Java is always pass-by-value

Java passes a **copy** of every argument. For an object, the copy is a copy of the *reference*, so the method can change the object, but can't make your variable point at a new one.

```java
static void rename(StringBuilder sb) { sb.append("!"); }          // changes the object you passed
static void replace(StringBuilder sb) { sb = new StringBuilder("new"); } // only changes the copy

StringBuilder s = new StringBuilder("hi");
rename(s);   // s is "hi!"
replace(s);  // s is still "hi!"
```

🎯 **Say this in the interview:** "Java is always pass-by-value. For objects, the value is the reference, so you can mutate the object but not reassign the caller's variable."

### 1.6 static, final and access modifiers

| Keyword | On a variable | On a method | On a class |
| --- | --- | --- | --- |
| `static` | One copy shared by the whole class | Called on the class, no object needed | Nested class that doesn't need an outer object |
| `final` | Assigned once | Can't be overridden | Can't be extended (`String` is final) |

| Access | Same class | Same package | Subclass | Everyone |
| --- | --- | --- | --- | --- |
| `private` | ✅ | | | |
| (none: package-private) | ✅ | ✅ | | |
| `protected` | ✅ | ✅ | ✅ | |
| `public` | ✅ | ✅ | ✅ | ✅ |

⚠️ **Trap:** `final` on a reference stops reassignment, not mutation: `final List<String> list = new ArrayList<>(); list.add("x");` is allowed.

### Interview questions

**Q: ⭐ What's the difference between the JDK, the JRE and the JVM?**

A: The JVM executes bytecode and provides memory management and JIT (just-in-time) compilation. The JRE is the JVM plus the standard class library, enough to run programs. The JDK adds the development tools: the compiler `javac`, debuggers and monitoring tools such as `jstack` and `jcmd`. Oracle stopped shipping a separate JRE with Java 11, so most people simply install a JDK.

**Q: ⭐ Is Java pass-by-value or pass-by-reference?**

A: Always pass-by-value. For objects, the value copied is the reference. So a method can change the object's fields through it, but assigning a new object to the parameter has no effect on the caller.

**Q: Why is Java called platform-independent? Is the JVM platform-independent?**

A: The bytecode is platform-independent: one `.class` file runs anywhere. The JVM itself isn't: each operating system and processor has its own JVM build that turns the same bytecode into native code.

**Q: Why use BigDecimal for money?**

A: `double` stores binary fractions, so values like 0.1 can't be represented exactly and errors add up. `BigDecimal` stores exact decimal digits with a scale, and lets you choose the rounding mode. Create it from a `String`, not a `double`, or you copy the binary error in.

**Q: What happens when you unbox null?**

A: A `NullPointerException`. It's a classic bug with `Map<String, Integer>`: `int count = map.get(key)` crashes when the key is missing. Use `getOrDefault(key, 0)`.

## Chapter 2: Strings, equality and hashCode

### 2.1 Strings are immutable

A `String` can never change after it's made. Every "change" makes a new String.

```java
String s = "order";
s.toUpperCase();          // makes "ORDER" and throws it away
s = s.toUpperCase();      // now s points at the new String
```

Why Java made Strings immutable:

- **Safe to share** between threads with no locks.
- **Safe as `HashMap` keys**: a key can't change after it's stored, so its hash stays valid. The hash is even cached inside the String.
- **Security**: a file path or class name can't be changed after it's been checked.
- **The String pool** (below) is only possible because nobody can change a pooled String.

### 2.2 The String pool

String **literals** are stored once in a shared pool on the heap.

```java
String a = "java";
String b = "java";
String c = new String("java");

a == b         // true: same pooled object
a == c         // false: new String forces a new object
a.equals(c)    // true: same characters
c.intern() == a // true: intern() returns the pooled copy
```

```mermaid
flowchart LR
  subgraph heap["Heap"]
    subgraph pool["String pool"]
      P["'java'"]
    end
    N["String object 'java'<br/>(made by new)"]
  end
  a --> P
  b --> P
  c --> N
```

### 2.3 Building Strings in a loop

`+` in a loop makes a new String each time, copying everything so far. Joining the numbers 0 to 9,999 with commas gives a String of 48,890 characters, but building it with `+=` copies about 239 million characters along the way.

```java
StringBuilder sb = new StringBuilder();
for (int i = 0; i < 10_000; i++) sb.append(i).append(',');
String csv = sb.toString();
```

- `StringBuilder`: mutable, fast, not thread-safe. Use it almost always.
- `StringBuffer`: the old, synchronized version. Rarely needed.
- For one line, `"a" + b + "c"` is fine: the compiler optimizes it.

### 2.4 `==` vs `equals`, and the hashCode contract

- `==` compares **references** for objects (same object?), and values for primitives.
- `equals` compares **meaning** (same content?), if the class overrides it.

The contract every interviewer asks about:

1. If `a.equals(b)`, then `a.hashCode() == b.hashCode()`. **Always.**
2. Equal hash codes do **not** mean equal objects (collisions are allowed).
3. `equals` must be reflexive, symmetric, transitive and consistent, and `x.equals(null)` is `false`.

```java
public final class Money {
    private final long paise;
    private final String currency;

    public Money(long paise, String currency) {
        this.paise = paise;
        this.currency = currency;
    }

    @Override public boolean equals(Object o) {
        if (this == o) return true;
        if (!(o instanceof Money m)) return false;   // pattern matching, Java 16+
        return paise == m.paise && currency.equals(m.currency);
    }

    @Override public int hashCode() {
        return Objects.hash(paise, currency);
    }
}
```

⚠️ **Trap:** override `equals` but not `hashCode`, and a `HashSet` happily stores two "equal" objects, because they land in different buckets. In modern Java, a `record` (Chapter 10) writes both for you.

### Interview questions

**Q: ⭐ Why is String immutable in Java?**

A: For safety and speed. Immutable Strings can be shared between threads without locks, used as `HashMap` keys whose hash can't change (and is cached), pooled so identical literals are stored once, and trusted after a security check, since a file name or class name can't be modified afterwards.

**Q: ⭐ What's the difference between `==` and `equals()`?**

A: `==` checks whether two references point to the same object; `equals()` checks logical equality as defined by the class. `new String("a") == "a"` is false, but `.equals` is true. For primitives, `==` compares values.

**Q: ⭐ What is the equals/hashCode contract, and what breaks if you violate it?**

A: Equal objects must have equal hash codes. If you override `equals` but not `hashCode`, two equal objects usually get different hash codes, land in different `HashMap` buckets, and `HashSet` keeps duplicates while `map.get` can't find a key that is "equal" to the one stored.

**Q: String, StringBuilder or StringBuffer?**

A: `String` for values that don't change. `StringBuilder` to build text in a loop: it's mutable, so it doesn't copy every time. `StringBuffer` is the synchronized, thread-safe version; you rarely need it, because builders are usually local to one method.

**Q: What does `intern()` do?**

A: It returns the canonical copy of the String from the pool, adding it if it isn't there yet. Two interned Strings with the same characters are the same object, so `==` works on them. It can save memory when many duplicate Strings live for a long time.

## Chapter 3: Object-oriented Java

### 3.1 The four pillars, with one example

A payment system, the kind you built in Node.js:

```java
public interface PaymentGateway {                        // abstraction: what, not how
    PaymentResult charge(Money amount, String orderId);
}

public abstract class BaseGateway implements PaymentGateway {
    private final HttpClient http;                        // encapsulation: hidden state
    protected BaseGateway(HttpClient http) { this.http = http; }
    protected HttpClient http() { return http; }
}

public class RazorpayGateway extends BaseGateway {      // inheritance
    public RazorpayGateway(HttpClient http) { super(http); }
    @Override
    public PaymentResult charge(Money amount, String orderId) {   // polymorphism
        // call Razorpay's API with http() …
        return PaymentResult.success("pay_" + orderId);
    }
}

PaymentGateway gateway = new RazorpayGateway(http);     // the caller sees only the interface
gateway.charge(new Money(49_900, "INR"), "ord_1");
```

| Pillar | Meaning | In the example |
| --- | --- | --- |
| **Encapsulation** | Hide state; expose behaviour | `http` is private; subclasses use `http()` |
| **Abstraction** | Depend on *what*, not *how* | Callers use `PaymentGateway` |
| **Inheritance** | Reuse and extend a parent | `RazorpayGateway extends BaseGateway` |
| **Polymorphism** | One call, behaviour chosen at runtime | `gateway.charge(…)` runs Razorpay's version |

### 3.2 Interface or abstract class?

| | Interface | Abstract class |
| --- | --- | --- |
| A class can have | Many (`implements A, B`) | One (`extends`) |
| Fields | Only constants (`public static final`) | Any fields, any access |
| Methods | Abstract, plus `default` and `static` methods (Java 8), `private` methods (Java 9) | Any |
| Constructors | No | Yes |
| Use it for | A capability or contract: `Comparable`, `PaymentGateway` | Shared state and code for closely related classes |

🎯 **Say this in the interview:** "Interface for a contract many unrelated classes can fulfil; abstract class when subclasses share state and code. Prefer interfaces, and prefer composition over inheritance."

### 3.3 Overloading vs overriding

| | Overloading | Overriding |
| --- | --- | --- |
| Where | Same class | Subclass |
| Signature | Same name, different parameters | Same name and parameters |
| Decided | At compile time | At runtime (dynamic dispatch) |
| Example | `charge(Money)`, `charge(Money, String)` | `RazorpayGateway.charge` replacing the parent's |

Rules for overriding: you can't reduce visibility (public stays public), you can return a subtype (covariant return), and you can't throw broader checked exceptions. `static` methods are **hidden**, not overridden; `private` and `final` methods can't be overridden.

### 3.4 Composition over inheritance

Inheritance ties a child to its parent's internals forever. Composition puts an object *inside* another and delegates to it.

```java
public class RetryingGateway implements PaymentGateway {
    private final PaymentGateway inner;   // has-a, not is-a
    public RetryingGateway(PaymentGateway inner) { this.inner = inner; }

    @Override
    public PaymentResult charge(Money amount, String orderId) {
        for (int attempt = 1; ; attempt++) {
            PaymentResult r = inner.charge(amount, orderId);   // same orderId: safe to repeat
            if (r.ok() || attempt == 3) return r;
        }
    }
}
```

This wraps *any* gateway with retries: the decorator pattern. Spring does the same thing with proxies for `@Transactional` (Chapter 14).

### 3.5 SOLID in one line each

| Letter | Principle | In the payment example |
| --- | --- | --- |
| **S** | Single responsibility: one reason to change | `RazorpayGateway` only talks to Razorpay |
| **O** | Open/closed: add behaviour without editing old code | Add `CashfreeGateway`; don't edit an `if` chain |
| **L** | Liskov substitution: a subtype works wherever its parent does | Any `PaymentGateway` can be passed to checkout |
| **I** | Interface segregation: small, focused interfaces | `Refundable` separate from `PaymentGateway` |
| **D** | Dependency inversion: depend on abstractions | Checkout takes a `PaymentGateway`, not a `RazorpayGateway`; Spring injects it |

### Interview questions

**Q: ⭐ Abstract class vs interface: when do you use which?**

A: An interface defines a contract that unrelated classes can implement, and a class can implement many. An abstract class shares state and code between closely related classes, and a class extends only one. Since Java 8, interfaces can have `default` methods, so the remaining difference is mainly state and constructors. Prefer interfaces.

**Q: ⭐ Overloading vs overriding?**

A: Overloading is the same method name with different parameters in one class, resolved at compile time. Overriding is a subclass replacing a parent method with the same signature, resolved at runtime through dynamic dispatch. Static methods can't be overridden, only hidden.

**Q: Why prefer composition over inheritance?**

A: Inheritance couples the child to the parent's implementation, so a change in the parent can break every child (the fragile base class problem), and Java allows only one parent. Composition holds a reference to another object and delegates, so behaviour can be combined and swapped at runtime, and it's easier to test with mocks.

**Q: Explain SOLID with an example from your work.**

A: Use the payment gateways: each gateway class talks to one provider (S); adding Cashfree means a new class, not editing old ones (O); any gateway can replace another (L); refunds live in their own interface (I); the checkout service depends on the `PaymentGateway` interface and the framework injects the implementation (D).

**Q: What is dynamic dispatch?**

A: The JVM picks which overridden method to run from the object's actual class at runtime, not from the variable's declared type. `PaymentGateway g = new RazorpayGateway(…); g.charge(…)` runs Razorpay's `charge`.

## Chapter 4: Exceptions

### 4.1 The hierarchy

```mermaid
flowchart TB
  T["Throwable"] --> E["Error<br/>(don't catch: OutOfMemoryError, StackOverflowError)"]
  T --> X["Exception<br/>(checked: you must catch or declare)"]
  X --> IO["IOException, SQLException…"]
  X --> R["RuntimeException<br/>(unchecked)"]
  R --> NPE["NullPointerException,<br/>IllegalArgumentException,<br/>IllegalStateException…"]
```

- **Checked** exceptions (`Exception` but not `RuntimeException`): the compiler forces you to `catch` them or add `throws` to the method. Meant for things a caller can recover from, like a missing file.
- **Unchecked** exceptions (`RuntimeException`): programming errors or failures nobody can reasonably handle right there. No `throws` needed.
- **Errors**: the JVM is in trouble. Don't catch them.

**🟢 Node.js bridge:** JavaScript has only "unchecked" errors; any function can throw anything. Java's checked exceptions make some failures part of the method's signature.

### 4.2 try-with-resources

Anything that implements `AutoCloseable` is closed for you, even when an exception is thrown:

```java
try (Connection conn = dataSource.getConnection();
     PreparedStatement ps = conn.prepareStatement("SELECT name FROM customers WHERE id = ?")) {
    ps.setLong(1, 38);
    try (ResultSet rs = ps.executeQuery()) {
        if (rs.next()) return rs.getString("name");
    }
}   // rs, ps and conn are closed here, in reverse order
```

If both the body and `close()` throw, the body's exception wins and the close exception is attached as a **suppressed** exception (`e.getSuppressed()`).

### 4.3 Custom exceptions and good habits

```java
public class InsufficientStockException extends RuntimeException {
    public InsufficientStockException(long productId, int wanted, int left) {
        super("Product " + productId + ": wanted " + wanted + ", only " + left + " left");
    }
}
```

- Throw **specific** exceptions; catch them at the layer that can do something (often a global handler, Chapter 13).
- Never swallow: `catch (Exception e) {}` hides bugs. At least log it, with the exception itself so the stack trace is kept.
- Wrap and rethrow with the cause: `throw new OrderFailedException("charge failed", e);`
- `finally` runs even after `return`. Don't `return` from `finally`: it silently throws away the exception.
- Most modern code (and Spring) prefers unchecked exceptions.

### Interview questions

**Q: ⭐ Checked vs unchecked exceptions?**

A: Checked exceptions extend `Exception` but not `RuntimeException`; the compiler forces callers to catch or declare them, and they model recoverable conditions like I/O failures. Unchecked exceptions extend `RuntimeException`, need no declaration, and usually signal programming errors or failures handled centrally. Spring wraps checked database exceptions into its unchecked `DataAccessException` for that reason.

**Q: What is try-with-resources, and what are suppressed exceptions?**

A: A `try (resource)` block closes every `AutoCloseable` resource automatically, in reverse order, whether or not an exception happened. If the body throws and `close()` throws too, the body's exception propagates and the close exception is attached to it as suppressed, so nothing is lost.

**Q: Does finally always run?**

A: Almost always: after normal completion, a `return`, or an exception. It doesn't run if the JVM exits (`System.exit`) or the thread is killed first. Returning from `finally` overrides the earlier return or exception, which hides errors.

**Q: Should you catch Exception or Throwable?**

A: Catch the most specific type you can handle. Catching `Throwable` also catches `Error`s like `OutOfMemoryError`, after which the JVM may be in a bad state. A top-level handler may catch `Exception` to log it and return a 500, but business code shouldn't.

## Chapter 5: Generics

### 5.1 Why generics

```java
List<String> names = new ArrayList<>();
names.add("Asha");
String first = names.get(0);   // no cast, and names.add(42) won't compile
```

A generic class or method takes a type as a parameter:

```java
public record Result<T>(T value, String error) {
    public static <T> Result<T> ok(T value) { return new Result<>(value, null); }
    public static <T> Result<T> fail(String error) { return new Result<>(null, error); }
}

Result<Order> r = Result.ok(order);
```

### 5.2 Type erasure

Generics exist only at compile time. The compiler checks the types, then **erases** them: at runtime, a `List<String>` and a `List<Integer>` are both just `List`.

Consequences:

- `new T()` and `new T[10]` don't compile: the type isn't known at runtime.
- `if (list instanceof List<String>)` doesn't work.
- You can't overload `void f(List<String>)` and `void f(List<Integer>)`: after erasure they're the same.
- Libraries that need the type at runtime (Jackson, Spring) ask for a `Class<T>` or a "type token".

### 5.3 Wildcards: PECS

`List<Integer>` is **not** a `List<Number>`, even though `Integer` is a `Number`. Otherwise you could add a `Double` to a list of integers. Wildcards solve it:

- `List<? extends Number>`: a list of *some* subtype of `Number`. You can **read** `Number`s from it, but not add (except `null`). It's a **producer**.
- `List<? super Integer>`: a list of `Integer` or a supertype. You can **add** `Integer`s, but reading gives you only `Object`. It's a **consumer**.

**PECS**: **P**roducer **E**xtends, **C**onsumer **S**uper.

```java
static double sum(List<? extends Number> nums) {          // reads: producer
    double total = 0;
    for (Number n : nums) total += n.doubleValue();
    return total;
}

static void addOneToTen(List<? super Integer> out) {       // writes: consumer
    for (int i = 1; i <= 10; i++) out.add(i);
}
```

`Collections.copy(List<? super T> dest, List<? extends T> src)` uses both.

### 5.4 Bounded types

```java
static <T extends Comparable<T>> T max(List<T> items) {
    T best = items.get(0);
    for (T item : items) if (item.compareTo(best) > 0) best = item;
    return best;
}
```

`<T extends Comparable<T>>` means "any `T` that can compare itself with another `T`".

### Interview questions

**Q: ⭐ What is type erasure?**

A: The compiler uses generic types to check your code, then removes them from the bytecode, replacing type parameters with their bounds (usually `Object`) and adding casts. At runtime a `List<String>` is a plain `List`. That's why you can't create `new T()`, check `instanceof List<String>`, or overload methods that differ only in type arguments.

**Q: ⭐ Explain `? extends` vs `? super` (PECS).**

A: `? extends T` accepts a list of `T` or any subtype; you can safely read `T`s from it but not add, so use it for producers. `? super T` accepts a list of `T` or any supertype; you can safely add `T`s but only read `Object`, so use it for consumers. Producer extends, consumer super.

**Q: Why isn't `List<Integer>` a subtype of `List<Number>`?**

A: Because then you could pass a `List<Integer>` where a `List<Number>` is expected and add a `Double` to it, breaking the list. Generics are invariant for safety; wildcards give you controlled flexibility.

**Q: What's a raw type, and why avoid it?**

A: Using a generic class without its type, such as `List list = new ArrayList();`. The compiler stops checking types, so mistakes become `ClassCastException`s at runtime. Raw types only exist for compatibility with code from before Java 5.

## Chapter 6: Collections and HashMap internals

### 6.1 The map of the Collections Framework

```mermaid
flowchart TB
  C["Collection"] --> L["List: ordered, duplicates allowed"]
  C --> S["Set: no duplicates"]
  C --> Q["Queue / Deque"]
  L --> AL["ArrayList"]
  L --> LL["LinkedList"]
  S --> HS["HashSet"]
  S --> LHS["LinkedHashSet"]
  S --> TS["TreeSet (sorted)"]
  Q --> PQ["PriorityQueue (heap)"]
  Q --> AD["ArrayDeque"]
  M["Map (not a Collection)"] --> HM["HashMap"]
  M --> LHM["LinkedHashMap"]
  M --> TM["TreeMap (sorted)"]
  M --> CHM["ConcurrentHashMap"]
```

### 6.2 Which one, and what it costs

| Class | get / contains | add | Order | Nulls | Notes |
| --- | --- | --- | --- | --- | --- |
| `ArrayList` | O(1) by index; O(n) contains | O(1) amortized at the end | Insertion | Yes | The default list; backed by an array |
| `LinkedList` | O(n) | O(1) at the ends | Insertion | Yes | Rarely better than `ArrayList` or `ArrayDeque` |
| `HashMap` | O(1) average | O(1) average | None | 1 null key, null values | The default map |
| `LinkedHashMap` | O(1) | O(1) | Insertion (or access) | Yes | Build an LRU cache with it |
| `TreeMap` | O(log n) | O(log n) | Sorted by key | No null keys | Red-black tree; `floorKey`, `ceilingKey`, ranges |
| `HashSet` | O(1) | O(1) | None | One null | A `HashMap` with dummy values underneath |
| `PriorityQueue` | O(1) peek | O(log n) offer/poll | Heap order | No | A min-heap by default |
| `ArrayDeque` | O(1) at both ends | O(1) | Insertion | No | Use it for stacks and queues, not `Stack` |
| `ConcurrentHashMap` | O(1) | O(1) | None | No nulls | Thread-safe without locking the whole map |

**ArrayList growth:** it starts with room for 10 elements on the first `add`, and when full it grows by half (10 → 15 → 22 → 33…), copying into a new array. Adding is O(1) on average ("amortized"), because copies are rare.

### 6.3 How HashMap works inside

```mermaid
flowchart TB
  K["put('ord_7', order)"] --> H["hash = h ^ (h >>> 16)<br/>h = key.hashCode()"]
  H --> I["index = hash & (n - 1)<br/>n = 16 buckets"]
  I --> B["bucket[index]"]
  B --> N1["Node: key, value, hash, next"]
  N1 --> N2["Node (collision: linked list)"]
  N2 --> TR["8+ nodes and 64+ buckets:<br/>becomes a red-black tree"]
```

Step by step, for `map.put(key, value)`:

1. **Hash the key.** Take `key.hashCode()` and mix its high bits into the low bits: `h ^ (h >>> 16)`. Without this, keys whose hash codes differ only in their high bits would all land in the same bucket.
2. **Pick a bucket.** `index = hash & (n - 1)`, where `n`, the number of buckets, is always a power of 2 (16 by default). With n = 16, `n - 1` is `1111` in binary, so the index is the hash's last 4 bits: a fast `%`.
3. **Store or replace.** An empty bucket gets a new node. Otherwise walk the bucket: a node with an equal key (same hash, then `equals`) has its value replaced; if none matches, the new node is added.
4. **Treeify long buckets.** When one bucket holds 8 or more nodes, and the table has at least 64 buckets, that bucket becomes a red-black tree, so a bad hash costs O(log n), not O(n). It turns back into a list at 6 or fewer.
5. **Resize.** When the number of entries goes over capacity × load factor (16 × 0.75 = 12), the table doubles to 32 buckets and every entry moves. Each entry either stays at index `i` or moves to `i + 16`, decided by one bit of its hash.

🎯 **Say this in the interview:** "HashMap hashes the key, spreads the high bits, picks a bucket with `hash & (n - 1)`, and chains collisions; chains of 8 become trees, and the table doubles past 75% full."

⚠️ **Trap:** a mutable key. Change a field used in `hashCode` after `put`, and the entry sits in the wrong bucket: `get` can't find it. Use immutable keys (Strings, records).

### 6.4 LinkedHashMap as an LRU cache

```java
class LruCache<K, V> extends LinkedHashMap<K, V> {
    private final int capacity;

    LruCache(int capacity) {
        super(16, 0.75f, true);          // true = order by access, not insertion
        this.capacity = capacity;
    }

    @Override
    protected boolean removeEldestEntry(Map.Entry<K, V> eldest) {
        return size() > capacity;        // drop the least recently used entry
    }
}
```

A classic interview follow-up: build it from scratch with a `HashMap` plus a doubly linked list. DSA Atlas has the pattern.

### 6.5 Iterators and ConcurrentModificationException

```java
for (String id : ids) {
    if (id.startsWith("x")) ids.remove(id);   // ConcurrentModificationException
}
ids.removeIf(id -> id.startsWith("x"));       // the right way
```

Most collections' iterators are **fail-fast**: they keep a count of changes (`modCount`), and throw when the collection changes underneath them, except through the iterator's own `remove()`. Concurrent collections (`ConcurrentHashMap`, `CopyOnWriteArrayList`) have **weakly consistent** iterators that never throw.

### 6.6 Comparable vs Comparator

```java
record Order(long id, long totalPaise, LocalDate date) implements Comparable<Order> {
    public int compareTo(Order o) { return Long.compare(id, o.id); }   // natural order
}

orders.sort(Comparator.comparingLong(Order::totalPaise).reversed()
        .thenComparing(Order::date));                                 // any other order
```

- `Comparable`: the class's one **natural order**, inside the class.
- `Comparator`: any number of orders, outside the class.
- ⚠️ Don't compare with `a - b`: it overflows for big values. Use `Integer.compare` / `Long.compare`.

### 6.7 Java for DSA rounds

| You need | Use | Instead of |
| --- | --- | --- |
| Stack | `Deque<Integer> st = new ArrayDeque<>(); st.push(x); st.pop();` | `Stack` (old, synchronized) |
| Queue / BFS | `Queue<int[]> q = new ArrayDeque<>(); q.offer(x); q.poll();` | `LinkedList` |
| Min-heap | `new PriorityQueue<>()` | |
| Max-heap | `new PriorityQueue<>(Comparator.reverseOrder())` | |
| Heap by a field | `new PriorityQueue<>((a, b) -> Integer.compare(a[1], b[1]))` | |
| Counting | `map.merge(c, 1, Integer::sum)` | `put(c, get(c) + 1)` |
| Default value | `map.getOrDefault(k, 0)` | |
| Group into lists | `map.computeIfAbsent(k, x -> new ArrayList<>()).add(v)` | |
| Sorted keys, floor/ceiling | `TreeMap`: `floorKey`, `ceilingKey` | |
| Sort an array of arrays | `Arrays.sort(iv, (a, b) -> Integer.compare(a[0], b[0]))` | |

### Interview questions

**Q: ⭐ How does HashMap work internally?**

A: It's an array of buckets. `put` hashes the key (`hashCode()` with the high bits mixed in), picks a bucket with `hash & (n - 1)`, then stores a node or, if a node with an equal key exists, replaces its value. Collisions chain as a linked list; a bucket with 8+ nodes in a table of 64+ buckets becomes a red-black tree. Past 75% full, the table doubles and entries are redistributed. `get` repeats the hash, finds the bucket, and compares with `equals`.

**Q: ⭐ What happens when two keys have the same hashCode?**

A: They land in the same bucket and are chained. Lookups compare the hash first, then `equals`, so both keys still work; only performance drops. Java 8+ turns long chains into balanced trees so the worst case is O(log n), which also limits denial-of-service attacks built on colliding keys.

**Q: ⭐ HashMap vs ConcurrentHashMap vs Hashtable?**

A: `HashMap` isn't thread-safe and allows one null key. `Hashtable` is the old class with every method synchronized on one lock, so it's slow under contention; don't use it. `ConcurrentHashMap` is thread-safe with fine-grained locking: since Java 8 it uses CAS (compare-and-swap) for empty buckets and locks only one bucket's first node when writing, so reads don't block. It allows no null keys or values, so `get` returning null always means "absent". Use `merge` and `compute` for atomic updates.

**Q: ArrayList vs LinkedList?**

A: `ArrayList` is backed by an array: O(1) access by index and cache-friendly iteration; inserting in the middle shifts elements. `LinkedList` gives O(1) insertion only if you already hold the node, but O(n) to reach it, and each node costs extra memory. In practice `ArrayList` wins almost always, and `ArrayDeque` wins for queues.

**Q: Why should HashMap keys be immutable?**

A: The bucket is chosen from the key's hash when it's stored. If a field used in `hashCode` changes afterwards, lookups compute a different bucket and the entry is effectively lost (still taking memory). Strings, boxed numbers and records are good keys.

**Q: What is a fail-fast iterator?**

A: An iterator that throws `ConcurrentModificationException` when the collection is structurally modified during iteration, other than through the iterator itself. It detects this with a modification counter. It's best-effort, not a thread-safety guarantee. Fail-safe (weakly consistent) iterators in concurrent collections never throw and may or may not see later changes.

**Q: Design an LRU cache.**

A: A `HashMap` from key to node for O(1) lookup, plus a doubly linked list ordered by recent use. `get` moves the node to the front; `put` adds at the front and, when over capacity, removes the tail node and its map entry. In Java, `LinkedHashMap` with `accessOrder = true` and `removeEldestEntry` gives the same thing in a few lines.

## Chapter 7: Lambdas, streams and Optional

### 7.1 Lambdas and functional interfaces

A **functional interface** has exactly one abstract method; a **lambda** is a short way to implement it.

| Interface | Method | Example |
| --- | --- | --- |
| `Function<T, R>` | `R apply(T)` | `o -> o.totalPaise()` |
| `Predicate<T>` | `boolean test(T)` | `o -> o.status() == PAID` |
| `Consumer<T>` | `void accept(T)` | `o -> log.info("{}", o)` |
| `Supplier<T>` | `T get()` | `() -> new ArrayList<>()` |
| `BiFunction<T, U, R>` | `R apply(T, U)` | `(a, b) -> a + b` |
| `UnaryOperator<T>` | `T apply(T)` | `s -> s.trim()` |

**Method references** shorten lambdas: `Order::totalPaise`, `System.out::println`, `ArrayList::new`.

A lambda can use local variables from around it only if they are **effectively final** (never reassigned).

### 7.2 Streams

**🟢 Node.js bridge:** streams are Java's `array.filter().map().reduce()`, but **lazy**: nothing runs until a terminal operation asks for a result.

```java
record Order(long id, String city, String status, long totalPaise) {}

List<Order> orders = List.of(
    new Order(1, "Delhi", "PAID", 49_900),
    new Order(2, "Mumbai", "PAID", 12_000),
    new Order(3, "Delhi", "FAILED", 30_000),
    new Order(4, "Delhi", "PAID", 25_100));

Map<String, Long> paidByCity = orders.stream()
    .filter(o -> o.status().equals("PAID"))                    // intermediate: lazy
    .collect(Collectors.groupingBy(Order::city,                // terminal: runs the pipeline
             Collectors.summingLong(Order::totalPaise)));
// {Delhi=75000, Mumbai=12000}   (Delhi: 49,900 + 25,100)
```

| Kind | Examples | Returns |
| --- | --- | --- |
| Intermediate (lazy) | `filter`, `map`, `flatMap`, `sorted`, `distinct`, `limit` | Another stream |
| Terminal (runs it) | `collect`, `forEach`, `reduce`, `count`, `findFirst`, `anyMatch` | A result |

Must-know collectors: `toList()`, `toMap(k, v)`, `groupingBy(k)`, `groupingBy(k, counting())`, `partitioningBy(pred)`, `joining(", ")`.

- A stream can be used **once**; a second terminal call throws `IllegalStateException`.
- `toMap` throws on duplicate keys unless you pass a merge function: `toMap(k, v, (a, b) -> a)`.
- `flatMap` flattens: `orders.stream().flatMap(o -> o.items().stream())`.
- ⚠️ **Trap:** `parallelStream()` runs on the shared ForkJoin common pool. It helps only for big, CPU-heavy work with no shared state, and can hurt a web server. Don't use it for I/O.

### 7.3 Optional

`Optional<T>` makes "maybe no value" part of a method's return type, instead of returning `null`.

```java
Optional<Customer> c = customerRepository.findById(38L);
String name = c.map(Customer::name).orElse("Guest");
Customer must = c.orElseThrow(() -> new NotFoundException("customer 38"));
```

- Use it as a **return type**. Not for fields, parameters or collections (return an empty list instead).
- `orElse(x)` always evaluates `x`; `orElseGet(() -> x)` only when empty. Use `orElseGet` when `x` is expensive.
- ⚠️ `optional.get()` without checking is just a `NullPointerException` with extra steps.

### Interview questions

**Q: ⭐ What's the difference between intermediate and terminal operations?**

A: Intermediate operations (`filter`, `map`, `sorted`) return a new stream and are lazy: they only describe the work. A terminal operation (`collect`, `count`, `forEach`) runs the whole pipeline, element by element, and returns a result. Laziness lets `findFirst` stop early and lets the stream fuse steps into one pass.

**Q: ⭐ map vs flatMap?**

A: `map` turns each element into exactly one element. `flatMap` turns each element into a stream and flattens all those streams into one: a list of orders into a stream of all their items. With `Optional`, `flatMap` avoids `Optional<Optional<T>>`.

**Q: What is a functional interface?**

A: An interface with exactly one abstract method (it can have `default` and `static` methods too), which a lambda or method reference can implement. `@FunctionalInterface` makes the compiler check it. Examples: `Runnable`, `Comparator`, `Function`, `Predicate`.

**Q: When would you use a parallel stream?**

A: Rarely: for large, CPU-bound, stateless work where splitting is cheap, like processing millions of numbers. It uses the common ForkJoin pool shared by the whole JVM, so in a web server it competes with other work, and for small data or I/O it's usually slower. Measure first.

**Q: Group a list of orders by city and sum their totals.**

A: `orders.stream().collect(Collectors.groupingBy(Order::city, Collectors.summingLong(Order::totalPaise)))`. Add a `filter` first for paid orders only. Explain that `groupingBy` returns a `HashMap` by default, and that you can pass `TreeMap::new` for sorted keys.

**Q: orElse vs orElseGet?**

A: `orElse(value)` evaluates its argument even when the Optional has a value; `orElseGet(supplier)` calls the supplier only when it's empty. Use `orElseGet` when the default is expensive or has side effects, like a database call.

## Chapter 8: Concurrency

### 8.1 Threads vs the event loop

**🟢 Node.js bridge:** in Node.js, one thread runs your JavaScript and the event loop waits for I/O, so two callbacks never run at the same instant and you never lock anything. A Spring Boot app on Tomcat handles each request on its **own thread**, about 200 at once by default. Those threads run truly in parallel and share the same objects, so shared state needs care.

```mermaid
flowchart LR
  subgraph node["Node.js"]
    EL["1 thread + event loop"] --> IO["I/O waits in the background"]
  end
  subgraph java["Spring Boot on Tomcat"]
    R1["request 1 → thread 1"]
    R2["request 2 → thread 2"]
    R3["request 3 → thread 3"]
    SH["shared objects:<br/>singleton beans, caches"]
    R1 --> SH
    R2 --> SH
    R3 --> SH
  end
```

### 8.2 The race, and three fixes

```java
class Counter {
    private int count = 0;
    void increment() { count++; }   // read, add 1, write: three steps
}
```

Two threads run `increment()` 1,000 times each and you get less than 2,000: both read 41, both write 42, and one increment is lost. That's a **race condition**.

```java
class SyncCounter {                           // 1. a lock
    private int count;
    synchronized void increment() { count++; }
}

class AtomicCounter {                         // 2. an atomic (CAS, no lock)
    private final AtomicInteger count = new AtomicInteger();
    void increment() { count.incrementAndGet(); }
}

class Counters {                              // 3. a concurrent collection
    private final ConcurrentHashMap<String, LongAdder> hits = new ConcurrentHashMap<>();
    void hit(String path) { hits.computeIfAbsent(path, p -> new LongAdder()).increment(); }
}
```

- `synchronized` takes the object's **monitor lock**: one thread at a time runs the block. It's **reentrant** (the same thread can enter again), and leaving the block publishes your writes to the next thread that takes the lock.
- `AtomicInteger` uses **CAS** (compare-and-swap): "set to 42 only if it's still 41", retried until it works. No blocking.
- `LongAdder` spreads a hot counter over several cells; it beats `AtomicLong` when many threads write.

### 8.3 volatile and visibility

Each thread may keep a variable in a CPU cache or a register, so one thread's write isn't guaranteed to be **visible** to another.

```java
class Worker implements Runnable {
    private volatile boolean running = true;     // without volatile, run() may never see false
    public void run() { while (running) { /* work */ } }
    public void stop() { running = false; }
}
```

- `volatile` guarantees **visibility** (every read sees the latest write) and **ordering** (no reordering around it).
- It does **not** make `count++` atomic. For that, use `synchronized` or an atomic.
- The rules behind all this are the Java Memory Model's **happens-before** relation: unlocking a lock, writing a `volatile`, and starting or joining a thread each guarantee that earlier writes are visible to the thread that follows.

🎯 **Say this in the interview:** "`volatile` is for visibility, not atomicity. A flag written by one thread and read by others is a good fit; a counter isn't."

### 8.4 Thread pools: ExecutorService

Creating a thread per task is expensive. A **thread pool** keeps threads alive and feeds them tasks.

```java
ExecutorService pool = new ThreadPoolExecutor(
    4,                                   // core threads, kept alive
    8,                                   // maximum threads
    60, TimeUnit.SECONDS,                // extra threads die after 60 s idle
    new ArrayBlockingQueue<>(100),       // bounded queue: 100 waiting tasks at most
    new ThreadPoolExecutor.CallerRunsPolicy());   // when full, the caller runs the task (back-pressure)

Future<Receipt> f = pool.submit(() -> gateway.charge(amount, "ord_1"));
Receipt r = f.get(2, TimeUnit.SECONDS);  // wait at most 2 s
pool.shutdown();
```

How a `ThreadPoolExecutor` decides, for each new task:

```mermaid
flowchart TB
  T["new task"] --> C{"fewer than<br/>core threads?"}
  C -->|yes| N1["start a new thread"]
  C -->|no| Q{"queue full?"}
  Q -->|no| QU["queue the task"]
  Q -->|yes| M{"fewer than<br/>max threads?"}
  M -->|yes| N2["start an extra thread"]
  M -->|no| REJ["rejection policy:<br/>Abort (default), CallerRuns,<br/>Discard, DiscardOldest"]
```

⚠️ **Trap:** `Executors.newFixedThreadPool(n)` uses an **unbounded** queue. Under load, tasks pile up until the JVM runs out of memory, and the max-threads setting never matters. In production, build a `ThreadPoolExecutor` with a bounded queue.

Sizing: for CPU-heavy work, about the number of cores (`Runtime.getRuntime().availableProcessors()`); for I/O-heavy work, more threads, roughly cores × (1 + wait time ÷ compute time). Or use virtual threads (8.6).

### 8.5 CompletableFuture

**🟢 Node.js bridge:** `CompletableFuture` is Java's `Promise`. `thenApply` is `.then(x => …)`, `thenCompose` is `.then(x => anotherPromise)`, `allOf` is `Promise.all`.

```java
CompletableFuture<Customer> customer = CompletableFuture.supplyAsync(() -> customers.find(38), pool);
CompletableFuture<List<Order>> orders = CompletableFuture.supplyAsync(() -> ordersRepo.byCustomer(38), pool);

CompletableFuture<Profile> profile = customer
    .thenCombine(orders, Profile::new)                 // both done → combine
    .orTimeout(2, TimeUnit.SECONDS)                    // fail if slower than 2 s
    .exceptionally(e -> Profile.empty());              // fallback on any error

Profile p = profile.join();
```

Without the second argument (`pool`), `supplyAsync` runs on the shared ForkJoin common pool. Don't run blocking I/O there: pass your own executor.

### 8.6 Virtual threads (Java 21+)

A **platform thread** is an operating-system thread: about a megabyte of stack, and a few thousand at most. A **virtual thread** is managed by the JVM: tiny, cheap, and you can have millions. When a virtual thread blocks on I/O, the JVM unmounts it and its carrier OS thread runs another one.

```java
try (ExecutorService ex = Executors.newVirtualThreadPerTaskExecutor()) {
    for (int i = 0; i < 10_000; i++) {
        int id = i;
        ex.submit(() -> httpClient.send(requestFor(id), BodyHandlers.ofString()));   // blocking code, cheap threads
    }
}   // waits for all tasks
```

- They let you write simple **blocking** code (like Node.js's `await`, but without `async` everywhere) and still handle huge concurrency.
- In Spring Boot, `spring.threads.virtual.enabled=true` runs each request on a virtual thread.
- They don't make CPU-heavy work faster, and you still must limit what's behind them: 10k virtual threads can open 10k database connections' worth of demand against a pool of 10.
- Before Java 24, a virtual thread blocking inside a `synchronized` block **pinned** its carrier thread; Java 24 fixed that.

### 8.7 Deadlock

Two threads each hold one lock and wait for the other's:

```java
// Thread 1                     // Thread 2
synchronized (accountA) {       synchronized (accountB) {
    synchronized (accountB) {       synchronized (accountA) {   // both wait forever
```

All four conditions must hold for a deadlock: mutual exclusion, hold and wait, no preemption, circular wait. Break any one:

- **Lock in a fixed order** (always the smaller account id first): breaks circular wait. The standard answer.
- `ReentrantLock.tryLock(1, SECONDS)`: give up and retry instead of waiting forever.
- Find them with `jstack <pid>`: it prints "Found one Java-level deadlock" and the threads involved.

### 8.8 Thread states

`NEW` → `RUNNABLE` → (`BLOCKED` waiting for a monitor lock · `WAITING` in `wait()`/`join()`/`park()` · `TIMED_WAITING` in `sleep(ms)`/`wait(ms)`) → `TERMINATED`.

`sleep` keeps any locks it holds; `wait` releases the object's lock until `notify`. Prefer `java.util.concurrent` tools (`BlockingQueue`, `CountDownLatch`, `Semaphore`) over `wait`/`notify`.

### Interview questions

**Q: ⭐ What's the difference between synchronized and volatile?**

A: `synchronized` gives mutual exclusion (one thread at a time in the block) and visibility of everything written inside it. `volatile` gives only visibility and ordering for a single variable, with no locking, so compound actions like `count++` are still unsafe. Use `volatile` for flags, `synchronized` or atomics for read-modify-write.

**Q: ⭐ How does a ThreadPoolExecutor handle a new task?**

A: Below the core size it starts a new thread. Otherwise it queues the task. If the queue is full and there are fewer than the maximum threads, it starts an extra thread. Otherwise it applies the rejection policy: by default it throws `RejectedExecutionException`; `CallerRunsPolicy` makes the submitting thread run it, which slows producers down. That's why an unbounded queue means the maximum is never used.

**Q: ⭐ How do you prevent deadlocks?**

A: Acquire locks in one global order, keep lock scopes small, never call unknown code while holding a lock, and use `tryLock` with a timeout where ordering isn't possible. Detect them with a thread dump (`jstack`), which reports deadlocked threads.

**Q: ⭐ What are virtual threads, and when would you use them?**

A: Lightweight threads scheduled by the JVM rather than the OS, final in Java 21. Blocking a virtual thread on I/O just unmounts it, so you can run a thread per request with millions of concurrent tasks and keep simple blocking code. Use them for I/O-bound servers; they don't help CPU-bound work, and you still need limits such as connection pools and semaphores in front of scarce resources.

**Q: How does ConcurrentHashMap achieve thread safety?**

A: Since Java 8, it uses CAS to insert into an empty bucket and locks only the first node of a bucket when changing it, so writers to different buckets don't block each other and reads take no lock. Size is tracked with striped counters. Methods like `computeIfAbsent` and `merge` are atomic per key.

**Q: Runnable vs Callable?**

A: `Runnable.run()` returns nothing and can't throw checked exceptions. `Callable.call()` returns a value and can throw. Submitting a `Callable` to an executor returns a `Future` you can `get()`.

**Q: What is a race condition? Give an example from a backend.**

A: When the result depends on the timing of threads touching shared state. Two requests each read the stock as 1 and both sell the last item. In memory you fix it with locks or atomics; across servers, with a database (`UPDATE … SET stock = stock - 1 WHERE stock > 0`), optimistic locking, or a distributed lock.

**Q: Why is ThreadLocal dangerous in a thread pool?**

A: Pool threads live forever, so a value you set and never `remove()` stays attached to that thread: it leaks memory and can leak one user's data into the next request served by the same thread. Always clear it in a `finally` block.

## Chapter 9: The JVM, memory and garbage collection

### 9.1 Memory areas

```mermaid
flowchart TB
  subgraph jvm["JVM process"]
    subgraph heap["Heap (shared by all threads, garbage collected)"]
      subgraph young["Young generation"]
        E["Eden"]
        S0["Survivor 0"]
        S1["Survivor 1"]
      end
      O["Old generation"]
    end
    MS["Metaspace (native memory):<br/>class metadata"]
    subgraph perthread["Per thread"]
      ST["Stack: frames, local variables,<br/>references"]
      PC["PC register"]
    end
    CC["Code cache: JIT-compiled code"]
  end
```

| Area | Holds | Error when full |
| --- | --- | --- |
| Heap | Every object and array | `OutOfMemoryError: Java heap space` |
| Metaspace | Class definitions (replaced PermGen in Java 8) | `OutOfMemoryError: Metaspace` |
| Thread stack | Method frames, primitives, references | `StackOverflowError` (deep recursion) |
| Code cache | Machine code from the JIT | JIT stops compiling (a warning) |

In `Order o = new Order();`, the **reference** `o` lives in the stack frame, and the **object** lives on the heap.

### 9.2 How garbage collection works

An object is garbage when nothing **reachable** points to it. The GC starts from **GC roots** (local variables on thread stacks, static fields, active threads) and marks everything it can reach; the rest is freed.

The **generational idea**: most objects die young (a request's temporary objects).

1. New objects go into **Eden**.
2. When Eden fills, a **minor GC** copies the survivors into a survivor space. Short-lived objects simply aren't copied: cleaning is cheap.
3. Objects that survive several minor GCs (up to 15, by default) are **promoted** to the old generation.
4. The old generation is collected less often, with more work: a **major** or **mixed** collection.

| Collector | Goal | When |
| --- | --- | --- |
| **G1** | Balance throughput and pauses; aims for 200 ms pauses by default | The default since Java 9; most servers |
| **ZGC** | Pauses under a millisecond, even with huge heaps | Latency-sensitive services; generational since Java 21 |
| **Parallel** | Highest throughput, longer pauses | Batch jobs |
| **Serial** | One thread, smallest overhead | Tiny containers, one CPU |

**Stop-the-world** pauses freeze every application thread. Modern collectors do most of their work alongside your threads and keep these pauses short.

### 9.3 Memory leaks in Java

The GC can't free what is still reachable. Common leaks:

- A `static` map used as a cache that never evicts.
- Listeners or callbacks registered and never removed.
- `ThreadLocal` values never removed in pooled threads.
- Unclosed connections, streams and result sets (use try-with-resources).
- A mutable `HashMap` key changed after insertion (the entry can't be found or removed).

### 9.4 Tuning and diagnosing

```bash
java -Xms512m -Xmx512m \                     # start and maximum heap (equal = no resizing)
     -XX:+UseG1GC -XX:MaxGCPauseMillis=200 \  # G1 and its pause goal
     -XX:+HeapDumpOnOutOfMemoryError \        # write a heap dump when memory runs out
     -jar app.jar

java -XX:MaxRAMPercentage=75.0 -jar app.jar   # in a container: heap = 75% of the container's memory
```

| Problem | Tool |
| --- | --- |
| High CPU, stuck threads, deadlocks | `jstack <pid>` or `jcmd <pid> Thread.print` (thread dump) |
| Memory growing | `jcmd <pid> GC.heap_dump heap.hprof`, opened in Eclipse MAT or VisualVM |
| GC pauses | GC logs: `-Xlog:gc*` |
| Everything, low overhead | Java Flight Recorder: `jcmd <pid> JFR.start duration=60s filename=rec.jfr` |

**Containers:** modern JVMs read the container's memory and CPU limits. With a 1 GB container and `MaxRAMPercentage=75`, the heap gets 768 MB, leaving room for metaspace, thread stacks and native memory. Set the heap to 100% and the container gets killed (exit code 137) instead of throwing `OutOfMemoryError`.

### 9.5 Class loading and the JIT

- **Class loading:** a class is loaded the first time it's used, by a chain of class loaders: bootstrap (core Java) → platform → application (your code). Each asks its parent first (**parent delegation**), so nobody can replace `java.lang.String` with their own.
- Then **linking** (verify the bytecode, prepare static fields) and **initialization** (run static initializers).
- **JIT:** the JVM starts by interpreting bytecode, counts how often each method runs, and compiles hot methods to machine code: first quickly (C1), then heavily optimized (C2). That's why a Java service is slower for its first minute or so: **warm-up**.

### Interview questions

**Q: ⭐ Explain the JVM memory areas.**

A: The heap holds all objects and is shared by threads and garbage collected, split into young (Eden plus two survivor spaces) and old generations. Each thread has its own stack of frames with local variables and references. Metaspace, in native memory, holds class metadata (it replaced PermGen in Java 8). The code cache holds JIT-compiled machine code.

**Q: ⭐ How does garbage collection work? What is generational GC?**

A: The collector marks everything reachable from GC roots (thread stacks, static fields) and reclaims the rest. Generational collectors exploit the fact that most objects die young: new objects go to Eden, minor GCs copy the few survivors, and long-lived objects are promoted to the old generation, which is collected less often.

**Q: ⭐ What's the difference between OutOfMemoryError and StackOverflowError?**

A: `StackOverflowError` means one thread's stack ran out of frames, almost always runaway recursion. `OutOfMemoryError` means an allocation failed: heap space (too many live objects or a leak), Metaspace (too many classes), or "unable to create native thread". Diagnose an OOM with a heap dump; a stack overflow with the repeating stack trace.

**Q: Which garbage collector would you choose?**

A: G1, the default, for most services. ZGC when latency matters and pauses must stay under a millisecond, especially with large heaps. Parallel for batch jobs that care only about throughput. Then measure with GC logs before tuning anything else.

**Q: How do you find a memory leak in production?**

A: Watch heap use after full GCs: if the floor keeps rising, there's a leak. Take two heap dumps some time apart (`jcmd GC.heap_dump`), compare them in Eclipse MAT, and follow the "dominator tree" to the objects retaining the most memory and the GC root holding them, often a static cache or a listener list.

**Q: Why is a Java service slow right after it starts?**

A: The JIT hasn't compiled the hot paths yet, classes are still loading, and caches and connection pools are empty. Warm it up before taking traffic (readiness probes, warm-up requests), or use class data sharing and ahead-of-time features to start faster.

**Q: How should you size the heap in a container?**

A: Use `-XX:MaxRAMPercentage` (around 70 to 75%) instead of a fixed `-Xmx`, so the heap follows the container limit and leaves room for metaspace, thread stacks and native buffers. If the whole process exceeds the limit, the container is killed with exit code 137, without any Java error.

## Chapter 10: Modern Java (8 → 25)

What changed, and what interviewers expect you to know:

| Version | Feature | One-line example |
| --- | --- | --- |
| 8 | Lambdas, streams, `Optional`, `java.time` | `list.stream().map(…)` |
| 9 | `List.of`, `Map.of` (immutable) | `List.of(1, 2, 3)` |
| 10 | `var` for local variables | `var orders = new ArrayList<Order>();` |
| 11 (LTS) | `HttpClient`, `String.isBlank()`, run a `.java` file directly | `java Hello.java` |
| 14 | Switch expressions | `int days = switch (m) { case FEB -> 28; default -> 31; };` |
| 15 | Text blocks | `"""` multi-line SQL or JSON `"""` |
| 16 | Records; pattern matching for `instanceof` | `if (o instanceof Money m) m.paise()` |
| 17 (LTS) | Sealed classes | `sealed interface Payment permits Upi, Card {}` |
| 21 (LTS) | Virtual threads; pattern matching for `switch`; record patterns; sequenced collections | `list.getFirst()`, `list.reversed()` |
| 25 (LTS) | Compact source files and instance `main`; flexible constructor bodies; scoped values | `void main() { IO.println("hi"); }` |

### 10.1 Records

A **record** is an immutable data class in one line: private final fields, a constructor, accessors, `equals`, `hashCode` and `toString`.

```java
public record OrderLine(long productId, int quantity, long unitPaise) {
    public OrderLine {                                    // compact constructor: validation
        if (quantity <= 0) throw new IllegalArgumentException("quantity must be positive");
    }
    public long totalPaise() { return quantity * unitPaise; }
}

var line = new OrderLine(7, 2, 18_999_00);
line.quantity();      // 2 (accessor, no "get")
line.totalPaise();    // 3799800 paise = ₹37,998
```

Perfect for DTOs (data transfer objects), events, keys and value objects. Not for JPA entities, which need a no-argument constructor and mutable fields.

### 10.2 Sealed classes and pattern matching

```java
sealed interface PaymentMethod permits Upi, Card, NetBanking {}
record Upi(String vpa) implements PaymentMethod {}
record Card(String last4, String network) implements PaymentMethod {}
record NetBanking(String bank) implements PaymentMethod {}

static String describe(PaymentMethod m) {
    return switch (m) {                                  // no default needed: the compiler knows all 3
        case Upi u -> "UPI " + u.vpa();
        case Card(String last4, String network) -> network + " •••• " + last4;   // record pattern
        case NetBanking nb -> "Net banking, " + nb.bank();
    };
}
```

Add a fourth payment type and every `switch` that misses it stops compiling: the compiler finds the code you forgot.

### Interview questions

**Q: ⭐ What is a record, and when wouldn't you use one?**

A: A compact, immutable data carrier: the compiler generates the constructor, accessors, `equals`, `hashCode` and `toString` from its components. Use it for DTOs, events and value objects. Don't use it for JPA entities (they need a no-arg constructor, mutability and proxies) or when you need inheritance (records are final).

**Q: What are sealed classes for?**

A: They restrict which classes can extend or implement a type, with `permits`. Combined with pattern-matching `switch`, the compiler can check that every case is handled, which models closed sets like payment methods or result types safely.

**Q: ⭐ What are the main features since Java 8 that you use?**

A: Lambdas, streams and `Optional` (8); `var` (10); switch expressions and text blocks (14, 15); records and `instanceof` patterns (16); sealed types (17); virtual threads and pattern matching in `switch` (21). Mention which LTS your project used and why you'd move to 21 or 25: virtual threads and long support.

**Q: Does `var` make Java dynamically typed?**

A: No. The compiler infers the type from the right-hand side, and it's fixed from then on: `var x = 1; x = "a";` doesn't compile. It only works for local variables with an initializer.

## Chapter 11: Maven and testing

### 11.1 Maven in five minutes

**🟢 Node.js bridge:** `pom.xml` is `package.json`; `~/.m2/repository` is a global `node_modules`; `./mvnw` (the Maven wrapper) is like pinning the npm version.

```xml
<project>
  <groupId>dev.himanshu</groupId>          <!-- like an npm scope -->
  <artifactId>orders-api</artifactId>      <!-- the package name -->
  <version>0.1.0</version>
  <parent>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-parent</artifactId>
    <version>4.2.0</version>              <!-- manages versions of everything below -->
  </parent>
  <dependencies>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-web</artifactId>   <!-- no version: the parent decides -->
    </dependency>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-test</artifactId>
      <scope>test</scope>                  <!-- only on the test classpath -->
    </dependency>
  </dependencies>
</project>
```

| Command | Does |
| --- | --- |
| `./mvnw test` | Compile and run the tests |
| `./mvnw package` | Build `target/orders-api-0.1.0.jar` |
| `./mvnw spring-boot:run` | Run the app |
| `./mvnw dependency:tree` | Show where every dependency comes from (find version conflicts) |

The lifecycle runs in order: `validate → compile → test → package → verify → install → deploy`. Asking for `package` runs everything before it.

| Scope | On the classpath when | Example |
| --- | --- | --- |
| `compile` (default) | Always | Spring, Jackson |
| `provided` | Compiling, not packaged | A servlet API supplied by the server |
| `runtime` | Running, not compiling | The PostgreSQL JDBC driver |
| `test` | Tests only | JUnit, Mockito |

**Gradle** does the same with a Groovy or Kotlin script (`build.gradle.kts`) and is faster on big builds. Know Maven well; know that Gradle exists.

### 11.2 Unit tests: JUnit and Mockito

```java
class CheckoutServiceTest {

    PaymentGateway gateway = mock(PaymentGateway.class);
    OrderRepository orders = mock(OrderRepository.class);
    CheckoutService checkout = new CheckoutService(gateway, orders);   // constructor injection pays off

    @Test
    void marksOrderPaidWhenChargeSucceeds() {
        var order = new Order(1L, 49_900L, Status.PENDING);
        when(orders.findById(1L)).thenReturn(Optional.of(order));
        when(gateway.charge(any(), eq("ord_1"))).thenReturn(PaymentResult.success("pay_1"));

        checkout.pay(1L);

        assertEquals(Status.PAID, order.getStatus());
        verify(orders).save(order);
    }

    @ParameterizedTest
    @ValueSource(ints = {0, -1})
    void rejectsNonPositiveQuantities(int quantity) {          // OrderLine is the record from Chapter 10
        assertThrows(IllegalArgumentException.class, () -> new OrderLine(7, quantity, 18_999_00));
    }
}
```

### 11.3 Testing Spring

| Annotation | Loads | Use for |
| --- | --- | --- |
| `@WebMvcTest(OrderController.class)` | Only the web layer; services are `@MockitoBean`s | Controllers: status codes, JSON, validation |
| `@DataJpaTest` | Only JPA and repositories | Queries and mappings |
| `@SpringBootTest` | The whole application | End-to-end flows |
| **Testcontainers** | A real PostgreSQL, Redis or Kafka in Docker for the test | Tests against the real database, not H2 |

The **test pyramid**: many fast unit tests, fewer slice tests, a handful of full integration tests.

### Interview questions

**Q: What happens when you run `mvn package`?**

A: Maven runs every lifecycle phase up to `package` in order: validate, compile the main code, compile and run the tests, then package the compiled classes and resources into a jar (for Spring Boot, an executable "fat" jar with all dependencies). If a test fails, the build stops.

**Q: How do you resolve a dependency version conflict?**

A: Find it with `mvn dependency:tree`. Maven picks the nearest version in the tree ("nearest wins"). Fix it by pinning the version in `<dependencyManagement>`, or by excluding the transitive dependency. With Spring Boot, prefer the version the Boot parent's BOM (bill of materials) manages.

**Q: ⭐ Mock vs stub vs spy?**

A: A stub returns canned answers (`when(...).thenReturn(...)`). A mock also lets you verify interactions (`verify(repo).save(order)`). A spy wraps a real object and calls real methods unless you stub them. Mock what you don't own the behaviour of (gateways, repositories), not the class under test.

**Q: @SpringBootTest vs @WebMvcTest?**

A: `@SpringBootTest` starts the full application context: slow, but tests the real wiring. `@WebMvcTest` starts only the MVC layer for the named controllers, with other beans mocked: fast, for request mapping, validation and JSON. Use slices for most tests and a few full tests.

**Q: Why Testcontainers instead of H2?**

A: H2 behaves differently from PostgreSQL: SQL dialect, locking, JSON types, constraint errors. Testcontainers starts the same database version you run in production in a Docker container, so tests catch real bugs.

## Chapter 12: Spring Boot core

### 12.1 Inversion of control and dependency injection

Without Spring, each class builds what it needs:

```java
class CheckoutService {
    private final PaymentGateway gateway = new RazorpayGateway(HttpClient.newHttpClient());   // hard-wired
}
```

With Spring, classes **declare** what they need, and the **IoC container** (the `ApplicationContext`) creates the objects (**beans**) and passes them in:

```java
@Service
public class CheckoutService {
    private final PaymentGateway gateway;
    private final OrderRepository orders;

    public CheckoutService(PaymentGateway gateway, OrderRepository orders) {   // constructor injection
        this.gateway = gateway;
        this.orders = orders;
    }
}

@Component
public class RazorpayGateway implements PaymentGateway { /* … */ }
```

**🟢 Node.js bridge:** exactly NestJS's providers and constructor injection.

Why constructor injection is preferred:

- Dependencies are `final` and never `null`.
- Easy to test: `new CheckoutService(mockGateway, mockRepo)`, no Spring needed.
- A class with eight constructor parameters is visibly doing too much.
- Field injection (`@Autowired private PaymentGateway gateway;`) hides dependencies and needs reflection to test.

### 12.2 Beans: stereotypes, configuration and choosing

| Annotation | Meaning |
| --- | --- |
| `@Component` | A generic bean, found by component scanning |
| `@Service` | A business-logic bean (same as `@Component`, clearer intent) |
| `@Repository` | A data bean; also translates database exceptions into Spring's `DataAccessException` |
| `@RestController` | A web controller whose return values become the response body |
| `@Configuration` + `@Bean` | Build beans in code: third-party classes, or beans needing setup |

```java
@Configuration
public class HttpConfig {
    @Bean
    RestClient razorpayClient(@Value("${razorpay.base-url}") String baseUrl) {
        return RestClient.builder().baseUrl(baseUrl).build();
    }
}
```

Two beans of the same type? Mark one `@Primary`, or pick by name with `@Qualifier("cashfreeGateway")`. You can also inject them all: `List<PaymentGateway> gateways`.

### 12.3 Bean scopes and lifecycle

| Scope | One instance per | Note |
| --- | --- | --- |
| `singleton` (default) | Application context | Shared by every request thread: **must be stateless or thread-safe** |
| `prototype` | Every injection or `getBean` | Spring doesn't manage its destruction |
| `request` | HTTP request | Web apps only |
| `session` | HTTP session | Web apps only |

```mermaid
flowchart LR
  A["Instantiate<br/>(constructor)"] --> B["Inject dependencies"]
  B --> C["BeanPostProcessors:<br/>before init"]
  C --> D["@PostConstruct /<br/>afterPropertiesSet"]
  D --> E["BeanPostProcessors:<br/>after init<br/>(proxies made here:<br/>@Transactional, @Async)"]
  E --> F["Ready: in use"]
  F --> G["@PreDestroy<br/>(on shutdown)"]
```

⚠️ **Trap:** a singleton service with a mutable field (`private Order current;`) is shared by every request thread at once: a race condition. Keep state in local variables or the database.

### 12.4 What @SpringBootApplication does

```java
@SpringBootApplication
public class OrdersApplication {
    public static void main(String[] args) { SpringApplication.run(OrdersApplication.class, args); }
}
```

`@SpringBootApplication` is three annotations:

1. `@Configuration`: this class can define beans.
2. `@ComponentScan`: find `@Component`, `@Service`, `@RestController`… in this package and below.
3. `@EnableAutoConfiguration`: configure beans automatically from what's on the classpath.

**Auto-configuration** is a set of `@Configuration` classes guarded by conditions: `@ConditionalOnClass(DataSource.class)` ("a JDBC driver is present"), `@ConditionalOnMissingBean` ("unless you defined your own"), `@ConditionalOnProperty`. Add `spring-boot-starter-data-jpa` and a PostgreSQL driver, and Boot creates a `DataSource`, a HikariCP connection pool, an `EntityManagerFactory` and a transaction manager for you. Run with `--debug` to see the **conditions report**: what was configured and why.

A **starter** is a dependency bundle: `spring-boot-starter-web` brings Spring MVC, Jackson and embedded Tomcat.

### 12.5 Configuration and profiles

```yaml
# application.yml
server:
  port: 8080
spring:
  datasource:
    url: jdbc:postgresql://localhost:5432/orders
    username: orders
    password: ${DB_PASSWORD}          # from an environment variable, never committed
razorpay:
  base-url: https://api.razorpay.com
---
spring:
  config:
    activate:
      on-profile: prod
  datasource:
    url: jdbc:postgresql://prod-db:5432/orders
```

- Later sources override earlier ones; command-line arguments and environment variables beat `application.yml`. `SPRING_DATASOURCE_URL` overrides `spring.datasource.url`.
- **Profiles** (`--spring.profiles.active=prod`) switch whole groups of settings.
- Bind a group of settings to a typed class with `@ConfigurationProperties(prefix = "razorpay")` on a record.

### Interview questions

**Q: ⭐ What is dependency injection, and why does Spring use it?**

A: Objects receive their dependencies from outside instead of creating them. Spring's IoC container creates beans and wires them. It decouples classes from concrete implementations (swap Razorpay for Cashfree, or a mock in tests), centralizes configuration, and lets Spring wrap beans in proxies that add transactions, security and caching.

**Q: ⭐ Constructor, setter or field injection?**

A: Constructor injection: dependencies can be `final`, the object is never half-built, tests construct it directly, and too many parameters reveal a class with too many jobs. Setter injection suits optional dependencies. Field injection hides dependencies and needs reflection to test; avoid it.

**Q: ⭐ What does @SpringBootApplication do, and how does auto-configuration work?**

A: It combines `@Configuration`, `@ComponentScan` and `@EnableAutoConfiguration`. Auto-configuration classes listed by each starter are applied only when their conditions match (`@ConditionalOnClass`, `@ConditionalOnMissingBean`, `@ConditionalOnProperty`), so Boot configures sensible defaults for what's on the classpath and backs off when you define your own bean. `--debug` prints the conditions report.

**Q: What are bean scopes? Is a singleton bean thread-safe?**

A: Singleton (default, one per context), prototype (new each time), and the web scopes request, session and application. A singleton isn't automatically thread-safe: every request thread uses the same instance, so it must hold no mutable per-request state.

**Q: Explain the bean lifecycle.**

A: Spring instantiates the bean, injects dependencies, runs `BeanPostProcessor`s before initialization, calls `@PostConstruct` (or `afterPropertiesSet`), then runs post-processors after initialization, which is where AOP proxies for `@Transactional` and `@Async` are created. On shutdown, `@PreDestroy` runs for singletons.

**Q: @Component vs @Bean?**

A: `@Component` goes on your own class and is found by component scanning. `@Bean` goes on a method in a `@Configuration` class that builds the object in code: for third-party classes you can't annotate, or when creation needs logic.

**Q: How do you handle two beans of the same type?**

A: Mark the default one `@Primary`, choose explicitly with `@Qualifier`, or inject `List<PaymentGateway>` or `Map<String, PaymentGateway>` (keyed by bean name) and pick at runtime, which is a clean strategy pattern.

## Chapter 13: Building a REST API

### 13.1 How a request travels through Spring MVC

```mermaid
sequenceDiagram
  participant C as Client
  participant T as Tomcat (thread from its pool)
  participant F as Filters (Security, CORS, logging)
  participant D as DispatcherServlet
  participant H as HandlerMapping
  participant I as Interceptors
  participant Ctl as OrderController
  participant J as Jackson (message converter)
  C->>T: POST /api/orders
  T->>F: request
  F->>D: request
  D->>H: which handler?
  H-->>D: OrderController.create
  D->>I: preHandle
  D->>J: JSON body → CreateOrderRequest (+ @Valid)
  D->>Ctl: create(request)
  Ctl-->>D: ResponseEntity<OrderResponse>
  D->>J: OrderResponse → JSON
  D-->>C: 201 Created + JSON
```

**🟢 Node.js bridge:** filters are Express middleware around everything; the `DispatcherServlet` is the router; interceptors are middleware that know which handler was chosen.

### 13.2 A controller

```java
public record CreateOrderRequest(
        @NotNull Long customerId,
        @NotEmpty List<@Valid Line> lines) {
    public record Line(@NotNull Long productId, @Min(1) @Max(10) int quantity) {}
}

public record OrderResponse(long id, String status, long totalPaise) {}

@RestController
@RequestMapping("/api/orders")
public class OrderController {
    private final OrderService orders;
    public OrderController(OrderService orders) { this.orders = orders; }

    @PostMapping
    public ResponseEntity<OrderResponse> create(@Valid @RequestBody CreateOrderRequest req,
                                                @RequestHeader("Idempotency-Key") String key) {
        OrderResponse created = orders.create(req, key);
        return ResponseEntity.created(URI.create("/api/orders/" + created.id())).body(created);
    }

    @GetMapping("/{id}")
    public OrderResponse get(@PathVariable long id) {
        return orders.get(id);       // throws OrderNotFoundException when missing
    }

    @GetMapping
    public PagedModel<OrderResponse> list(@RequestParam(defaultValue = "PENDING") String status, Pageable page) {
        return new PagedModel<>(orders.list(status, page));   // ?page=0&size=20&sort=createdAt,desc
    }
}
```

- `@RequestBody`: JSON body → object (Jackson). `@PathVariable`: `/orders/{id}`. `@RequestParam`: `?status=…`. `@RequestHeader`: a header.
- `@Valid` runs the Jakarta Bean Validation annotations (`@NotNull`, `@Min`); a failure becomes a 400 before your code runs.
- Return records as DTOs, never JPA entities: entities leak internal fields and can trigger lazy loading while Jackson serializes them.

### 13.3 Errors in one place

```java
@RestControllerAdvice
public class ApiErrors {

    @ExceptionHandler(OrderNotFoundException.class)
    ProblemDetail notFound(OrderNotFoundException e) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.NOT_FOUND, e.getMessage());
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    ProblemDetail invalid(MethodArgumentNotValidException e) {
        var pd = ProblemDetail.forStatusAndDetail(HttpStatus.BAD_REQUEST, "Validation failed");
        pd.setProperty("errors", e.getBindingResult().getFieldErrors().stream()
                .map(f -> f.getField() + ": " + f.getDefaultMessage()).toList());
        return pd;
    }
}
```

`ProblemDetail` is the standard JSON error format (RFC 9457: `type`, `title`, `status`, `detail`), built into Spring 6 and later.

### 13.4 Filter vs interceptor vs AOP

| | Filter | HandlerInterceptor | AOP aspect |
| --- | --- | --- | --- |
| Part of | Servlet container | Spring MVC | Spring core |
| Sees | Raw request and response, every request | The chosen controller method | Any Spring bean's method calls |
| Good for | Security, CORS, request IDs, compression | Per-handler checks, timing | Transactions, caching, retries, audit logging |

### Interview questions

**Q: ⭐ Walk me through what happens when a request hits a Spring Boot app.**

A: Tomcat takes a thread from its pool and passes the request through the servlet filter chain (security, CORS, logging). The `DispatcherServlet` asks the handler mappings which controller method matches, runs interceptors' `preHandle`, converts the body with Jackson and validates it, calls the method, converts the return value to JSON, runs `postHandle`/`afterCompletion`, and writes the response. Exceptions go to `@ControllerAdvice` handlers.

**Q: ⭐ How do you handle exceptions globally?**

A: A `@RestControllerAdvice` class with `@ExceptionHandler` methods that map each exception type to a status and a body, ideally `ProblemDetail`. Validation errors (`MethodArgumentNotValidException`) become 400 with field messages; not-found becomes 404; anything unexpected is logged and becomes a 500 without leaking internals.

**Q: @Controller vs @RestController?**

A: `@RestController` is `@Controller` plus `@ResponseBody` on every method: return values are written to the response body (JSON). `@Controller` alone returns view names for server-side templates.

**Q: Why not return JPA entities from controllers?**

A: They expose internal fields and relations, can trigger lazy-loading queries (or `LazyInitializationException`) during JSON serialization, can recurse infinitely on two-way relations, and couple your API to your table design. Map to DTO records.

**Q: How many requests can Spring Boot on Tomcat handle at once?**

A: By default Tomcat's pool has up to 200 worker threads, so 200 requests are processed concurrently; more wait in the accept queue. With virtual threads enabled, each request gets a cheap virtual thread instead, and the real limit moves to downstream resources such as the database connection pool.

## Chapter 14: Data with JPA and transactions

> 🗄️ **Practice in Schemata:** [One query instead of N+1](https://himanshu-mamgain.github.io/schemata/questions/jpa-join-fetch), [N+1 in JPA and Hibernate](https://himanshu-mamgain.github.io/schemata/questions/jpa-n-plus-one) and [Optimistic locking with @Version](https://himanshu-mamgain.github.io/schemata/questions/jpa-optimistic-locking).

### 14.1 Entities and repositories

```java
@Entity
@Table(name = "orders")
public class Order {
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)     // set LAZY explicitly: the default is EAGER
    @JoinColumn(name = "customer_id")
    private Customer customer;

    @OneToMany(mappedBy = "order", cascade = CascadeType.ALL, orphanRemoval = true)
    private List<OrderItem> items = new ArrayList<>();

    @Enumerated(EnumType.STRING)
    private Status status;

    @Version
    private long version;                                     // optimistic locking

    protected Order() {}                                      // JPA needs a no-arg constructor
}

public interface OrderRepository extends JpaRepository<Order, Long> {
    List<Order> findByStatusOrderByIdDesc(Status status);    // query written from the method name

    @Query("select o from Order o join fetch o.customer where o.id in :ids")
    List<Order> findWithCustomers(@Param("ids") List<Long> ids);   // one query, no N+1
}
```

| Relation | Default fetch | Recommended |
| --- | --- | --- |
| `@ManyToOne`, `@OneToOne` | **EAGER** | Set `LAZY` |
| `@OneToMany`, `@ManyToMany` | LAZY | Keep `LAZY` |

**🟢 Node.js bridge:** an entity is a Sequelize or Prisma model; a `JpaRepository` gives you `findById`, `save`, `deleteById` and paging for free, like Prisma's client.

### 14.2 The persistence context

Inside a transaction, Hibernate keeps every entity it loaded in the **persistence context** (the first-level cache):

- Loading the same id twice returns the **same object**, without a second query.
- **Dirty checking:** change a field of a managed entity, and Hibernate writes an `UPDATE` at commit, with no `save()` call needed.
- **Flush:** pending changes are sent as SQL before a query that needs them, and at commit.

```mermaid
stateDiagram-v2
  [*] --> Transient: new Order()
  Transient --> Managed: persist() / save()
  Managed --> Managed: change fields → UPDATE at flush
  Managed --> Detached: transaction ends / clear()
  Detached --> Managed: merge()
  Managed --> Removed: remove()
  Removed --> [*]: DELETE at flush
```

`LazyInitializationException` means you touched a lazy relation after the persistence context closed (outside the transaction). Fix it by fetching what you need inside the transaction (`join fetch`, `@EntityGraph`) or by returning a DTO, not by making everything eager.

⚠️ **Trap:** Spring Boot keeps the persistence context open during the whole web request by default (`spring.jpa.open-in-view=true`, with a warning at startup). It hides lazy-loading problems by firing queries from the view layer. Set it to `false` and fetch deliberately.

### 14.3 The N+1 problem

```java
List<Order> orders = orderRepository.findAll();   // 1 query
orders.forEach(o -> o.getCustomer().getName());   // + 1 query per order
```

For 50 orders, that's 51 queries instead of 1. Fixes, in order of preference: `join fetch` or `@EntityGraph` for to-one relations; `@BatchSize` / `hibernate.default_batch_fetch_size` for collections (`WHERE order_id IN (…)` in chunks); a DTO projection for read-only screens. Spot it by logging SQL (`logging.level.org.hibernate.SQL=debug`) and counting queries per request.

### 14.4 @Transactional: how it really works

```java
@Service
public class CheckoutService {
    @Transactional
    public void pay(long orderId) {
        Order o = orders.findById(orderId).orElseThrow();
        o.markPaid();                       // dirty checking writes the UPDATE at commit
        ledger.record(o);                   // same transaction
    }                                       // commit here; a RuntimeException rolls back
}
```

Spring wraps the bean in a **proxy**. Callers talk to the proxy, which opens a transaction, calls your method, then commits or rolls back:

```mermaid
sequenceDiagram
  participant Caller as OrderController
  participant P as Proxy (made by Spring)
  participant TM as Transaction manager
  participant S as Real CheckoutService
  Caller->>P: pay(7)
  P->>TM: begin (take a connection from HikariCP)
  P->>S: pay(7)
  S-->>P: returns (or throws)
  P->>TM: commit (or rollback on RuntimeException)
  P-->>Caller: result
```

The rules that follow from the proxy, which interviewers love:

1. **Self-invocation skips it.** `this.pay()` from another method of the same class calls the real object, not the proxy: no transaction. Move the method to another bean.
2. **Rollback rules:** by default it rolls back on unchecked exceptions (`RuntimeException`, `Error`) and **commits** on checked exceptions. Use `@Transactional(rollbackFor = Exception.class)` to change that.
3. **Visibility:** annotate public methods. Proxies can't intercept `private` methods.
4. **Catching inside** the method and not rethrowing means the proxy sees success and commits.
5. Keep transactions **short**: no remote HTTP calls inside them. A slow payment API call would hold a database connection the whole time.

| Propagation | Meaning |
| --- | --- |
| `REQUIRED` (default) | Join the current transaction, or start one |
| `REQUIRES_NEW` | Pause the current one and run in a new, independent transaction (audit logs that must survive a rollback) |
| `MANDATORY` | Fail if there's no transaction |
| `SUPPORTS` | Join one if it exists; otherwise run without |
| `NOT_SUPPORTED` | Run without a transaction, pausing any current one |
| `NEVER` | Fail if there's a transaction |
| `NESTED` | A savepoint inside the current transaction: roll back part of it |

`@Transactional(readOnly = true)` on read methods lets Hibernate skip dirty checking, and some setups send it to a read replica. `isolation = Isolation.REPEATABLE_READ` sets the database isolation level for that transaction ([the Isolation Levels topic](/topic/isolation-levels/?read) explains each level).

### 14.5 The connection pool

Opening a database connection takes several round trips (TCP, TLS, authentication), so Spring Boot keeps a pool with **HikariCP**: 10 connections by default (`spring.datasource.hikari.maximum-pool-size`). Each transaction borrows one and returns it at the end.

- 200 Tomcat threads and 10 connections: at most 10 requests touch the database at once; the rest wait up to `connection-timeout` (30 seconds by default) and then fail.
- More connections isn't always faster: PostgreSQL slows down with too many active connections. A common starting point is around (CPU cores × 2) + disks on the database server, then measure.
- 4 app instances × 10 connections = 40 connections on the database: plan the total.

### 14.6 Schema changes

Never let Hibernate change a production schema (`spring.jpa.hibernate.ddl-auto` should be `validate` or `none` there). Use **Flyway** or **Liquibase**: numbered SQL migrations (`V1__create_orders.sql`, `V2__add_coupon.sql`) run at startup or in the pipeline, the same way everywhere.

### Interview questions

**Q: ⭐ How does @Transactional work? Why doesn't it work when I call the method from the same class?**

A: Spring creates a proxy around the bean; the proxy starts a transaction, calls the target method, and commits or rolls back. A call from inside the same object (`this.method()`) goes straight to the target and bypasses the proxy, so no transaction starts. Fix it by moving the method to another bean, or injecting the proxy.

**Q: ⭐ Which exceptions trigger a rollback?**

A: By default, unchecked exceptions (`RuntimeException` and `Error`). Checked exceptions commit unless you set `rollbackFor`. And if you catch an exception inside the method and don't rethrow, the proxy never sees it and commits.

**Q: ⭐ What is the N+1 problem, and how do you solve it in JPA?**

A: Loading N parents with one query and then one more query per parent for a relation. Solve it with `join fetch` or `@EntityGraph` for to-one relations, batch fetching (`@BatchSize`) for collections, or DTO projections that select only the needed columns. Detect it by logging SQL and counting queries per request.

**Q: Lazy vs eager loading, and what is LazyInitializationException?**

A: Eager loads the relation with the parent; lazy loads it on first access through a proxy. `@ManyToOne` defaults to eager, `@OneToMany` to lazy; best practice is lazy everywhere and fetching explicitly per use case. `LazyInitializationException` happens when a lazy relation is first touched after the session closed: fetch it inside the transaction or use a DTO.

**Q: Explain propagation REQUIRED vs REQUIRES_NEW.**

A: `REQUIRED` joins the caller's transaction, so everything commits or rolls back together. `REQUIRES_NEW` suspends the caller's transaction and runs in its own, committing independently: for example, saving an audit record of a failed payment that must survive the main transaction's rollback. It needs a second connection from the pool.

**Q: Optimistic vs pessimistic locking in JPA?**

A: Optimistic locking (`@Version`) adds `WHERE version = ?` to every update; if another transaction changed the row first, zero rows match and Hibernate throws `OptimisticLockException`, and you retry. Pessimistic locking (`@Lock(PESSIMISTIC_WRITE)`) runs `SELECT … FOR UPDATE`, making others wait. Optimistic suits rare conflicts; pessimistic suits hot rows.

**Q: What does `save()` do for a new and for an existing entity?**

A: For a new entity (null id), Spring Data calls `persist`, which schedules an `INSERT`. For one with an id, it calls `merge`, which loads the row and copies the state over. Inside a transaction, a managed entity doesn't need `save()` at all: dirty checking writes the changes at commit.

**Q: Your API slows down under load and logs show "Connection is not available, request timed out". Why?**

A: The HikariCP pool is exhausted: all connections are borrowed and requests wait for the 30-second timeout. Common causes: long transactions (remote calls inside `@Transactional`), connection leaks, N+1 queries, or too many app threads for the pool. Fix the slow transactions first, then size the pool deliberately.

## Chapter 15: Production-ready Spring Boot

### 15.1 Health, metrics and logs

Add `spring-boot-starter-actuator`:

| Endpoint | Shows | Use |
| --- | --- | --- |
| `/actuator/health` | `UP` or `DOWN`, with checks for the database, disk, Redis… | Load balancer and ECS health checks |
| `/actuator/health/liveness` and `/readiness` | "Is the process alive?" and "Can it take traffic?" | Kubernetes probes; readiness waits for warm-up |
| `/actuator/metrics`, `/actuator/prometheus` | Request timings, JVM memory, GC, pool usage (Micrometer) | Dashboards and alerts |
| `/actuator/info` | Build version, Git commit | "Which version is running?" |

Expose only what you need (`management.endpoints.web.exposure.include=health,info,prometheus`), and never expose `env` or `heapdump` publicly.

Logging: SLF4J with Logback, JSON logs in production, and a **correlation ID** in every line via the MDC (mapped diagnostic context), so you can follow one request across services:

```java
log.info("Charging order {} for {} paise", orderId, amount);   // placeholders: no string building when disabled
```

### 15.2 Spring Security for an API

```mermaid
flowchart LR
  R["Request with<br/>Authorization: Bearer eyJ…"] --> F1["SecurityFilterChain"]
  F1 --> F2["BearerTokenAuthenticationFilter:<br/>validate JWT signature, expiry"]
  F2 --> F3["SecurityContext:<br/>who is calling, with which roles"]
  F3 --> F4["AuthorizationFilter:<br/>URL rules"]
  F4 --> C["Controller<br/>(@PreAuthorize for method rules)"]
```

```java
@Configuration
@EnableMethodSecurity
public class SecurityConfig {
    @Bean
    SecurityFilterChain api(HttpSecurity http) throws Exception {
        return http
            .csrf(csrf -> csrf.disable())                                  // stateless API with tokens, no cookies
            .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(a -> a
                .requestMatchers("/actuator/health/**").permitAll()
                .requestMatchers(HttpMethod.POST, "/api/refunds/**").hasRole("ADMIN")
                .anyRequest().authenticated())
            .oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults()))   // validate JWTs
            .build();
    }
}
```

- **Authentication** is who you are; **authorization** is what you may do.
- Store passwords with `BCryptPasswordEncoder` (slow on purpose), never plain or with a fast hash.
- Disable CSRF (cross-site request forgery) protection only for stateless APIs that use tokens, not cookies.
- **CORS** (cross-origin resource sharing) is configured in the same chain, for browsers on other origins.

### 15.3 Packaging and running in Docker

```dockerfile
FROM eclipse-temurin:25-jdk AS build
WORKDIR /src
COPY . .
RUN ./mvnw -q -DskipTests package

FROM eclipse-temurin:25-jre
WORKDIR /app
COPY --from=build /src/target/orders-api-0.1.0.jar app.jar
USER 1000
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75", "-jar", "app.jar"]
```

- A multi-stage build: the JDK compiles, a smaller JRE image runs it.
- `MaxRAMPercentage` keeps the heap inside the container's memory limit (Chapter 9).
- `USER 1000`: don't run as root.
- **Graceful shutdown** is on by default since Spring Boot 3.4: on `SIGTERM`, the server stops taking new requests and lets running ones finish (`spring.lifecycle.timeout-per-shutdown-phase`, 30 seconds by default). This is exactly what the ECS lab's exit code 137 was missing: a Spring Boot app handles the stop signal for you.

### Interview questions

**Q: ⭐ How do you make a Spring Boot service production-ready?**

A: Health checks and liveness/readiness through Actuator; metrics with Micrometer to Prometheus; structured JSON logs with correlation IDs; externalized config and secrets from the environment or a secrets manager; Flyway migrations; timeouts, retries and circuit breakers on remote calls; graceful shutdown; a bounded connection pool; and the JVM sized to the container. Then load-test it.

**Q: ⭐ How does JWT authentication work in Spring Security?**

A: The client sends `Authorization: Bearer <token>`. A filter in the security filter chain validates the token's signature and expiry against the issuer's public keys, builds an `Authentication` with the user's roles, and stores it in the `SecurityContext`. Authorization rules then check URLs, and `@PreAuthorize` checks methods. No session is stored on the server.

**Q: Authentication vs authorization?**

A: Authentication proves who the caller is (password, token). Authorization decides what that authenticated caller may do (roles, permissions). A 401 means "not authenticated"; a 403 means "authenticated, but not allowed".

**Q: Liveness vs readiness?**

A: Liveness: is the process healthy, or should it be restarted? Readiness: can it take traffic right now? During warm-up, or while a dependency is down, the app is alive but not ready, so the load balancer stops sending it requests without killing it.

## Chapter 16: Microservices with Spring

### 16.1 Calling other services

```java
@Bean
RestClient paymentsClient(RestClient.Builder builder) {
    return builder.baseUrl("http://payments:8080").build();
}

PaymentResponse r = paymentsClient.post()
    .uri("/payments")
    .header("Idempotency-Key", "ord_7-attempt")   // the same key on every retry
    .body(new PaymentRequest(7, 49_900))
    .retrieve()
    .body(PaymentResponse.class);
```

- **`RestClient`** (Spring 6.1+) is the modern blocking client; Spring Boot 4.2 deprecates its `RestTemplate` support in favour of `RestClient`.
- **`WebClient`** is the reactive, non-blocking client (Spring WebFlux).
- Always set **connect and read timeouts**. A call with no timeout can hold a thread forever.

### 16.2 Resilience: timeouts, retries, circuit breakers

With Resilience4j:

```java
@CircuitBreaker(name = "payments", fallbackMethod = "queueForLater")
@Retry(name = "payments")
public PaymentResponse charge(PaymentRequest req) { return client.charge(req); }

PaymentResponse queueForLater(PaymentRequest req, Throwable e) {
    outbox.save(req);                       // try again later instead of failing the user
    return PaymentResponse.pending();
}
```

```yaml
resilience4j:
  circuitbreaker:
    instances:
      payments:
        sliding-window-size: 20
        minimum-number-of-calls: 10      # the default is 100: nothing would open in a small test
        failure-rate-threshold: 50       # open when half of the last 20 calls failed
        wait-duration-in-open-state: 30s
  retry:
    instances:
      payments:
        max-attempts: 3
        wait-duration: 200ms
```

- **Retry** only idempotent operations, or send an idempotency key, with backoff and jitter so retries don't stampede.
- A **circuit breaker** stops calling a failing service for a while (open), then lets a few test calls through (half-open). The [Circuit Breaker topic](/topic/circuit-breaker/?read) shows the states.
- With the annotations, Resilience4j applies `Retry` outside `CircuitBreaker`: the breaker counts every attempt, and once it's open, each retry fails fast with `CallNotPermittedException` instead of calling the failing service.

### 16.3 Kafka with Spring

```java
@Service
class OrderEvents {
    private final KafkaTemplate<String, OrderPaid> kafka;
    OrderEvents(KafkaTemplate<String, OrderPaid> kafka) { this.kafka = kafka; }

    void publish(OrderPaid e) {
        kafka.send("order-paid", String.valueOf(e.orderId()), e);   // key = order id: one partition, in order
    }
}

@Component
class InvoiceListener {
    @KafkaListener(topics = "order-paid", groupId = "invoices")
    void on(OrderPaid e) {
        if (invoices.existsByOrderId(e.orderId())) return;   // idempotent: Kafka can deliver twice
        invoices.create(e);
    }
}
```

- The **key** decides the partition, and order is kept only within a partition.
- A **consumer group** shares a topic's partitions among its instances: 6 partitions, 3 instances, 2 partitions each.
- Delivery is at least once by default, so consumers must be **idempotent**.
- Publishing an event in the same flow as a database write? Use the **transactional outbox**: write the event to an `outbox` table in the same transaction, and publish it from there, so you never commit without the event or publish without the commit.

### 16.4 Caching with Redis

```java
@Cacheable(cacheNames = "products", key = "#id")
public ProductDto get(long id) { return repo.findById(id).map(ProductDto::from).orElseThrow(); }

@CacheEvict(cacheNames = "products", key = "#id")
public void updatePrice(long id, long paise) { /* … */ }
```

`@EnableCaching` plus `spring-boot-starter-data-redis` stores these in Redis. Same proxy rules as `@Transactional`: self-invocation skips the cache. Set a TTL, and know the classic problems: stale data, the thundering herd on expiry, and caching misses ([the Distributed Cache topic](/topic/distributed-cache/?read)).

### Interview questions

**Q: ⭐ How do you make service-to-service calls resilient?**

A: Timeouts on every call; retries with exponential backoff and jitter, only for idempotent requests or with an idempotency key; a circuit breaker to stop hammering a failing dependency and fail fast; bulkheads (separate pools) so one slow dependency can't use every thread; and fallbacks such as queuing the work. Monitor all of it.

**Q: ⭐ How do you guarantee an event is published when the database transaction commits?**

A: The transactional outbox: in the same transaction as the business change, insert the event into an outbox table; a separate process (a poller or change-data-capture like Debezium) publishes it to Kafka and marks it sent. It gives at-least-once publishing without distributed transactions, so consumers must be idempotent.

**Q: How does Kafka keep messages in order?**

A: Only within a partition. Messages with the same key go to the same partition, so keying by order id keeps one order's events in sequence. There's no ordering across partitions.

**Q: RestTemplate, RestClient or WebClient?**

A: `RestClient` for new blocking code (it has a fluent API, and Spring Boot 4.2 deprecated `RestTemplate` support in its favour); `WebClient` for reactive, non-blocking applications. With virtual threads, the blocking `RestClient` scales well too.

**Q: How does @Cacheable work, and what are its pitfalls?**

A: It's a proxy: before the method runs, it looks up the key in the cache and returns the cached value on a hit; on a miss it calls the method and stores the result. Pitfalls: self-invocation bypasses it, missing eviction leaves stale data, no TTL lets the cache grow, and caching mutable objects or `null` results can surprise you.

## Chapter 17: Capstone project: Orders and Payments API

Rebuild something you've already built in Node.js. You know the domain, so you can talk about it with real numbers in interviews.

```mermaid
flowchart LR
  U["Client"] --> API["orders-api<br/>Spring Boot"]
  API --> PG["PostgreSQL<br/>(Flyway)"]
  API --> R["Redis<br/>(product cache)"]
  API --> PAY["Payment provider<br/>(RestClient + circuit breaker)"]
  API --> K["Kafka<br/>order-paid"]
  K --> INV["invoice listener<br/>(idempotent)"]
```

| # | Milestone | Shows the interviewer | Status |
| --- | --- | --- | --- |
| 1 | `POST /api/orders`, `GET /api/orders/{id}`, validation, `ProblemDetail` errors | REST, DTO records, global errors | ⏳ Pending |
| 2 | PostgreSQL with JPA, Flyway migrations, no N+1 on the list endpoint | JPA, fetch plans, migrations | ⏳ Pending |
| 3 | `POST /api/orders/{id}/pay` with an `Idempotency-Key`, and `@Version` on stock | Transactions, idempotency, locking | ⏳ Pending |
| 4 | Payment call through `RestClient` with timeout, retry and a circuit breaker | Resilience | ⏳ Pending |
| 5 | `order-paid` event via an outbox table to Kafka; an idempotent listener | Events, outbox, at-least-once | ⏳ Pending |
| 6 | JWT security, `ADMIN` for refunds | Spring Security | ⏳ Pending |
| 7 | Unit tests, `@WebMvcTest`, Testcontainers integration tests | Testing | ⏳ Pending |
| 8 | Docker image, Actuator health, deployed on ECS (the Deploy on ECS topic) | Production | ⏳ Pending |
| 9 | Load test: 200 requests a second; find and fix one bottleneck | Performance story for interviews | ⏳ Pending |

Write down for each milestone: one decision you made, one alternative you rejected, and one number (latency, query count, pool size). That's your project deep-dive answer.

## Chapter 18: The interview playbook

### 18.1 What the rounds look like

| Round | What they test | Prepare with |
| --- | --- | --- |
| Online assessment / DSA | 2–3 problems, 60–90 minutes | DSA Atlas; Java idioms from 6.7 |
| Java and backend fundamentals | This guide's ⭐ questions, and code reading | Chapters 1–9, out loud |
| Low-level design | Classes, interfaces, patterns for a small system (parking lot, rate limiter, LRU) | Chapter 3, SOLID, records, sealed types |
| System design | Architecture, scaling, trade-offs | Structura topics |
| Project deep-dive | Your decisions and their numbers | Chapter 17, plus your Node.js projects |
| Hiring manager / behavioural | Ownership, conflict, impact | Stories in STAR form (situation, task, action, result) |

### 18.2 "Why Java, when you've done Node.js?"

> "I've built production backends in Node.js for 4 years: payments across four providers, an SQS lead pipeline, an OCPP server for EV chargers. The backend ideas are the same; I've added Java and Spring Boot because much of the backend work at product companies runs on them, and I rebuilt my orders and payments service in Spring Boot to learn it properly: JPA without N+1, transactions, and a circuit breaker on the payment call. Thinking in threads instead of the event loop was the biggest change, and it made me much more careful about shared state."

### 18.3 Rapid-fire round: 30 one-liners

| Question | One-line answer |
| --- | --- |
| Why is `String` immutable? | Thread safety, safe hash keys, the String pool, security |
| `==` vs `equals`? | Same object vs same meaning |
| equals/hashCode contract? | Equal objects must have equal hash codes |
| HashMap default capacity, load factor? | 16 buckets, 0.75: resizes past 12 entries |
| When does a bucket become a tree? | 8+ nodes, and 64+ buckets |
| HashMap null key? | One allowed (bucket 0); ConcurrentHashMap allows none |
| ArrayList growth? | By half: 10 → 15 → 22 |
| Fail-fast iterator? | Throws `ConcurrentModificationException` when changed underneath |
| Checked vs unchecked? | Must be handled or declared vs `RuntimeException`, not required |
| `final`, `finally`, `finalize`? | Can't change · always runs · deprecated GC hook, don't use |
| Abstract class vs interface? | Shared state and one parent vs a contract, many allowed |
| Overloading vs overriding? | Compile-time, same class vs runtime, subclass |
| Pass-by-value? | Always; object references are copied |
| `volatile`? | Visibility and ordering, not atomicity |
| `synchronized`? | One thread at a time; reentrant; publishes writes |
| CAS? | Set only if unchanged; retry; how atomics avoid locks |
| Fixed thread pool trap? | Unbounded queue: memory runs out under load |
| Deadlock fix? | Lock in a fixed order; or `tryLock` with a timeout |
| Virtual threads? | JVM-managed cheap threads for blocking I/O (Java 21) |
| Heap vs stack? | Objects, shared vs frames and locals, per thread |
| Default GC? | G1, since Java 9 |
| PermGen? | Replaced by Metaspace in Java 8 |
| Record? | Immutable data class; generated equals, hashCode, toString |
| Stream laziness? | Nothing runs until a terminal operation |
| `@SpringBootApplication`? | `@Configuration` + `@ComponentScan` + `@EnableAutoConfiguration` |
| Default bean scope? | Singleton: must be stateless |
| Best injection? | Constructor |
| `@Transactional` self-call? | Skips the proxy: no transaction |
| Default rollback? | Unchecked exceptions only |
| N+1 fix? | `join fetch`, `@EntityGraph`, batch fetching, DTOs |

### 18.4 The night before

- Re-read every ⭐ answer and say it out loud in under a minute.
- Write `HashMap.put`, an LRU cache and a thread-safe counter on paper.
- Draw the Spring request flow and the `@Transactional` proxy from memory.
- Have three numbers ready from your projects: a latency you cut, a volume you handled, a bug you found.

## Revision cheat sheet

### Java idioms

```java
// Collections
var list = new ArrayList<Integer>();            List.of(1, 2, 3);          // immutable
var map = new HashMap<String, Integer>();       map.merge(k, 1, Integer::sum);
map.getOrDefault(k, 0);                         map.computeIfAbsent(k, x -> new ArrayList<>()).add(v);
Deque<Integer> stack = new ArrayDeque<>();      stack.push(1); stack.pop();
Queue<Integer> q = new ArrayDeque<>();          q.offer(1); q.poll();
var minHeap = new PriorityQueue<Integer>();     var maxHeap = new PriorityQueue<Integer>(Comparator.reverseOrder());

// Streams
list.stream().filter(x -> x > 2).map(x -> x * 10).toList();
orders.stream().collect(Collectors.groupingBy(Order::city, Collectors.counting()));
orders.stream().sorted(Comparator.comparingLong(Order::totalPaise).reversed()).limit(5).toList();

// Concurrency
var counter = new AtomicInteger();              counter.incrementAndGet();
try (var ex = Executors.newVirtualThreadPerTaskExecutor()) { ex.submit(task); }
CompletableFuture.supplyAsync(() -> load(), pool).thenApply(this::map).orTimeout(2, TimeUnit.SECONDS);
```

### Numbers to remember

| Number | Meaning |
| --- | --- |
| 16 and 0.75 | `HashMap` default buckets and load factor (resize after 12 entries) |
| 8 / 6 / 64 | Treeify a bucket at 8 nodes, back to a list at 6, only with 64+ buckets |
| 10, ×1.5 | `ArrayList` first capacity and growth |
| −128 to 127 | The `Integer` cache: `Integer.valueOf` returns shared objects in this range, so `==` happens to work there and fails outside |
| 200 | Tomcat's default maximum worker threads |
| 10 | HikariCP's default maximum pool size |
| 30 s | HikariCP's default connection timeout; Spring's default graceful-shutdown phase timeout |
| 15 | The most minor GCs an object survives before promotion |
| 8, 11, 17, 21, 25 | The LTS Java versions; 29 is next (September 2027) |

### The Spring proxy rules

| Annotation | Works through a proxy, so… |
| --- | --- |
| `@Transactional` | Self-calls skip it; rollback on unchecked only; public methods |
| `@Cacheable` | Self-calls skip the cache |
| `@Async` | Self-calls run synchronously; needs `@EnableAsync` |
| `@PreAuthorize` | Self-calls skip the security check |

### Where to go next in Structura

- [Processes and Threads](/topic/processes-threads/?read): what the JVM's threads are underneath.
- [Isolation Levels](/topic/isolation-levels/?read): what `@Transactional(isolation = …)` really changes.
- [Circuit Breaker](/topic/circuit-breaker/?read), [Kafka](/topic/kafka/?read), [Distributed Cache](/topic/distributed-cache/?read): the patterns behind Chapter 16.
- [Clean Architecture](/topic/clean-architecture/?read) and [Monolith vs Microservices](/topic/monolith-microservices/?read): how to structure the capstone.
- [Deploy an App on ECS](/topic/ecs-deploy/?read): where the capstone ends up.
