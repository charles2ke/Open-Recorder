# Security

Open-Recorder is a static browser app. It has no application server, user accounts or
application-managed secrets. Notes and audio are stored in the user's browser. Speech
recognition behavior depends on the browser; Chrome sends speech audio to Google's service.

Please report suspected vulnerabilities privately through the repository's GitHub Security
tab using **Report a vulnerability**, if available. Do not include real recordings, transcripts
or other private user data in a report. Dependency and code scanning are run through Dependabot
and CodeQL.
