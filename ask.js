async function main() {
  const prompt = process.argv.slice(2).join(' ');
  if (!prompt) {
    console.log('Usage: node ask.js "<your prompt here>"');
    process.exit(1);
  }

  console.log(`Sending prompt: "${prompt}"...`);

  try {
    const response = await fetch('http://localhost:3000/api/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prompt }),
    });

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const result = await response.json();
    if (result.status === 'success') {
      console.log('\n--- ChatGPT Response ---');
      console.log(result.data);
      console.log('------------------------');
    } else {
      console.log(`\nServer returned status: ${result.status}`);
      if (result.message) {
        console.log(`Message: ${result.message}`);
      }
    }
  } catch (error) {
    console.error('Failed to communicate with API server. Make sure it is running via "npm run server"');
    console.error(error.message);
  }
}

main();
