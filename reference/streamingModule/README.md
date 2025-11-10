# Internal Testing of the Streaming Voice Agent

## Setup

1. SSH in to the target Pi and add a test directory.
2. It will be a little smoother if you Install docker and the docker compose plugin on the pi before proceeding. The installation script will check for this and will walk you through adding it if you don’t have it installed, but the process is cleaner if you just install it first. I will sort this out for version next.
3. Clone Repo into the new directory and open it: https://github.com/Nasoni-LLC/accessh2o-control-raspberry-pi.git
4. Clone/Checkout branch streamingGMAv2
5. Navigate to /faucet/voice/streamingModule/ and create a .env file.
6. Add and save contents.Mical’s .env file
7. From the faucet/voice/streamingModule directory, either via SSH or directly in a Pi terminal, run the Installation script

```bash
bash install.sh
```

## Expected results:

- The installation script will execute a build through docker.
- Once the build is complete all services will automatically start.
- The application will verify health of all containers and endpoints.
- A browser session will automatically launch and the agent will be put in Wake Word mode. You should be able to verify visually that the agent is ready and that Wake word (faucet) detection is enabled. You can also skip the confirmation and move directly to the wake word.

## Initiate Testing

- Confirm Wake Word auto enable is present. The app should load in a browser window and the Wake word (faucet) checkbox should be checked in the UI. Please report back if not.
- Confirm Wake word functions (first time might require granting browser permission to access mic and speaker).
- Known issue - Wake word lag time for first time enablement. If more than 8 seconds, something is wrong.
- Bug Resolution - The VAD confusion at the beginning of the session has been resolved. If you experience this at all in your testing, please let me know. As a fallback, the workaround is to forcefully interrupt the agent and execute 1-2 voice commands. This resets server-side VAD and will stabilize the system. Please let me know if you need to do this because it will indicate that my fix was incomplete.
- Known issue - You may experience times when voice command or med script interactions get cut off mid sentence, followed by unrequested voice command execution. I have isolated this problem to an imbalance in the interruption logic. Essentially, if the volume is set too high, the agent’s own responses can trigger an interruption event, causing cascading voice command executions. I should have this fixed today now that I understand what is happening. For now, if you turn your speaker volume down, this should fully resolve.
- Ask the agent what voice commands it knows.

## Run through standard voice commands:

- Normal Mode
- Grooming Mode
- Fountain Mode
- Hot
- Warm
- Cold

## Run through inference voice commands

- e.g. Make the temperature as LOW as it will go (avoid using the actual key words).
- e.g. Make the temperature RIGHT IN THE MIDDLE.
- e.g. Change modes a few times and then say “Go back to the prior mode.”

## Start a medication session.

- Run through with no affirmative water actions.
- Run through again, but test cancelling mid session with some type of cancel medication session inference command.
- Run through again, but ask for water when prompted to confirm decision tree/voice command execution.
