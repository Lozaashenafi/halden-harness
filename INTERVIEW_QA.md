# Interview preparation: explain the implementation and its limits

**Q: How do an HTTP request and a relay item reach the same product code?**  
A: Both adapters create the shared production runtime. Order management and the delivery router are shared; transport handlers do authentication/validation and pass the normalized request onward. I would point to `src/core/production-runtime.ts`, `src/server.ts`, and `src/relay/handlers.ts`.

**Q: How is a mold connected to a rule?**  
A: Discovery stores each answer with a stable evidence ID and persona metadata. The compiler writes evidence references to each rule and decision. The implementation trace maps evidence IDs to mold rule IDs, flow/step IDs and verification cases. The checked-in Cedar example is synthetic, clearly marked `scripted-fixture`.

**Q: Why is the declarative plan not treated as code?**  
A: It is parsed by strict Zod schemas and interpreted by a bounded engine. Tool names and service permissions are checked against trusted host policy; model-authored scope is not an authorization grant. Unsupported instructions fail closed.

**Q: What does a holdout pass mean here?**  
A: It means the candidate passed a local, separately authored synthetic suite through the same runtime in isolated state. It is not independent external certification. Candidate, policy, runtime and suite fingerprints are bound into a local eligibility record.

**Q: What does the GitHub artifact prove?**  
A: A private repository exists with a remote `main` commit. A remote package manifest fingerprint matched the saved signed authorization for `library-run/desk/1.0.0`. It proves repository publication of that package. It does not prove deployment, SimHours traffic, issue creation, or a retained local publisher receipt.

**Q: Why are issues, deliveries and conversations not in the evidence directories?**  
A: Raw runtime data is ignored under `data/`, and the private local directories do not contain a safe, run-bound export. Mixed delivery records cannot prove which version served an external request. I disclose those as missing rather than attribute unrelated or synthetic records to the graded run.

**Q: What would you change before claiming deployment readiness?**  
A: Complete the official sandbox contract and image digest/port entrypoint, create and record issue linkage with authorized GitHub permissions, persist an authenticated successful publication receipt, run a new approved real-model candidate through examination, and collect run-bound live delivery/version-switch evidence. None should be inferred from unit tests or a GitHub push.
