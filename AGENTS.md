# Project instructions

- Preserve the single Next.js App Router application and modular monolith architecture.
- Keep UI pages/components, REST Route Handlers, feature services, MongoDB repositories, and integrations in their assigned layers.
- Keep API Route Handlers thin: authenticate, validate, invoke a service, and format the HTTP response.
- Use the official MongoDB Node.js driver. Do not add an ORM or Auth.js MongoDB adapter without discussing a specific requirement first.
- Google Sign-In is the only organizer authentication method. Guests use shared links and do not receive accounts, passwords, or OTP.
- Preserve one active event per user and check Owner/Co-organizer permissions in backend services.
- Use private S3 for photos and receipts when that feature is implemented. Do not expose AWS credentials to browser code.
- Do not select or configure an email provider until the owner approves one.
- Application logging is excluded from V1. Do not add application log collections, logging packages, CloudWatch application logs, or log-based alarms.
- Keep scheduled jobs in this repository and design them for idempotent retries.
- Treat the SDD, Database Design, and API Design Markdown references as requirements; record unresolved decisions without inventing answers.
- Do not add microservices, Redis, Kafka, Kubernetes, or unrelated dependencies.
